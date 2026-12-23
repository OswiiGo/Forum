import { randomUUID } from 'node:crypto';
import { transaction, keyOf } from './db.mjs';
import { mediaBatch, deleteRows } from './media.mjs';
import { bool, choice, fail, idOf, invalid, missing, requireAdmin, requireUser, text } from './security.mjs';

const normalize = (value) =>
  keyOf(value)
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();

function settings(db) {
  const row = db.prepare('SELECT enabled,terms_json FROM review_settings WHERE id=1').get();
  return { enabled: !!row?.enabled, keywords: row ? JSON.parse(row.terms_json) : [] };
}

function configure(db, input) {
  const enabled = bool(input.enabled, 'enabled');
  if (!Array.isArray(input.keywords) || input.keywords.length > 200) invalid('keywords');
  const unique = new Map();
  for (const raw of input.keywords) {
    const value = text(raw, 'keywords', 1, 80);
    const key = normalize(value);
    if (!key) invalid('keywords');
    if (!unique.has(key)) unique.set(key, value);
  }
  if (enabled && !unique.size) invalid('keywords');
  const keywords = [...unique.values()];
  transaction(db, () => {
    db.prepare('DELETE FROM review_settings WHERE id=1').run();
    db.prepare('INSERT INTO review_settings(id,enabled,terms_json) VALUES(1,?,?)').run(
      Number(enabled),
      JSON.stringify(keywords),
    );
  });
  return { enabled, keywords };
}

export function matchesForReview(db, ...fields) {
  const { enabled, keywords } = settings(db);
  if (!enabled) return [];
  const normalized = fields.map(normalize);
  return keywords.filter((term) => {
    const key = normalize(term);
    return normalized.some((field) => field.includes(key));
  });
}

// The caller always owns the same transaction as the topic/reply write.
// Persist the original matches so edits to the rules never release queued posts.
export function enqueue(db, kind, id, matches) {
  if (!matches.length) return id;
  db.prepare(
    'INSERT INTO review_queue(id,topic_id,reply_id,matched_json,submitted_at) VALUES(?,?,?,?,?)',
  ).run(
    randomUUID(),
    kind === 'topic' ? id : null,
    kind === 'reply' ? id : null,
    JSON.stringify(matches),
    new Date().toISOString(),
  );
  return id;
}

function queue(ctx, page, pageSize) {
  const { db } = ctx;
  const total = db.prepare('SELECT COUNT(*) AS n FROM review_queue').get().n;
  const rows = db
    .prepare(
      `SELECT q.*,t.id AS parent,t.title,t.category_id,u.id AS author_id,u.name,u.role,
       CASE WHEN q.topic_id IS NULL THEN r.body ELSE t.body END AS body
     FROM review_queue q LEFT JOIN replies r ON r.id=q.reply_id
       JOIN topics t ON t.id=COALESCE(q.topic_id,r.topic_id)
       JOIN users u ON u.id=COALESCE(r.user_id,t.user_id)
     ORDER BY q.submitted_at,q.id LIMIT ? OFFSET ?`,
    )
    .all(pageSize, (page - 1) * pageSize);
  const filesFor = (column) =>
    mediaBatch(
      ctx,
      column,
      rows.filter((r) => r[column]).map((r) => ({ id: r[column] })),
    );
  const topics = filesFor('topic_id'),
    replies = filesFor('reply_id');
  const items = rows.map((row) => ({
    kind: row.reply_id ? 'reply' : 'topic',
    id: row.reply_id ?? row.topic_id,
    reviewId: row.id,
    topicId: row.parent,
    categoryId: row.category_id,
    title: row.title,
    body: row.body,
    createdAt: row.submitted_at,
    author: { id: row.author_id, name: row.name, role: row.role },
    matchedKeywords: JSON.parse(row.matched_json),
    media: (row.reply_id ? replies.get(row.reply_id) : topics.get(row.topic_id)) ?? [],
  }));
  return { items, total, page, pageSize };
}

function decide(ctx, kind, id, input) {
  const { db, media } = ctx;
  const decision = choice(input.decision, 'decision', ['approve', 'reject']);
  const review = text(input.reviewId, 'reviewId', 1, 36);
  const topic = kind === 'topic';
  const table = topic ? 'topics' : 'replies';
  const column = topic ? 'topic_id' : 'reply_id';
  const removed = transaction(db, () => {
    // Claim exactly the version the reviewer saw. Either a withdrawal or
    // another decision can win first, in which case this operation is stale.
    const claimed = db.prepare('DELETE FROM review_queue WHERE id=? AND ' + column + '=?').run(review, id);
    if (!claimed.changes) fail(409, 'review_closed', 'This submission is no longer awaiting review.');
    if (decision === 'approve') return [];
    const post = db.prepare('SELECT * FROM ' + table + ' WHERE id=?').get(id);
    db.prepare(
      `INSERT INTO review_rejections(kind,post_id,user_id,topic_id,category_id,title,created_at,reviewed_at)
      VALUES(?,?,?,?,?,?,?,?)`,
    ).run(
      kind,
      id,
      post.user_id,
      post.topic_id ?? null,
      post.category_id ?? null,
      post.title ?? '',
      post.created_at,
      new Date().toISOString(),
    );
    return deleteRows(db, table, id);
  });
  removed.forEach(media.remove);
  return { ok: true };
}

export function removeReceipt({ db, user }, kind, id) {
  const result = db
    .prepare('DELETE FROM review_rejections WHERE kind=? AND post_id=? AND user_id=?')
    .run(kind, id, user.id);
  if (!result.changes) missing();
  return { ok: true };
}

// The receipt retains no copy of another person's title. When the parent
// itself is under review, never reveal its new title or link via a reply.
export function myReplies(ctx, page, pageSize, parent = null) {
  requireUser(ctx.user);
  const params = { owner: ctx.user.id };
  if (parent) params.parent = parent;
  const filter = parent ? ' AND r.topic_id=:parent' : '';
  const source = ` FROM (
    SELECT r.id,r.topic_id,r.body,r.created_at,q.submitted_at AS changed,'pending' AS review_status
    FROM replies r JOIN review_queue q ON q.reply_id=r.id WHERE r.user_id=:owner${filter}
    UNION ALL
    SELECT r.post_id,r.topic_id,'',r.created_at,r.reviewed_at,'rejected'
    FROM review_rejections r WHERE r.kind='reply' AND r.user_id=:owner${filter}
  ) x`;
  const total = ctx.db.prepare('SELECT COUNT(*) AS n' + source).get(params).n;
  const rows = total
    ? ctx.db
        .prepare(
          `SELECT x.*,t.title,q.id AS hidden${source}
     JOIN topics t ON t.id=x.topic_id LEFT JOIN review_queue q ON q.topic_id=x.topic_id
     ORDER BY x.changed DESC,x.id DESC LIMIT :n OFFSET :offset`,
        )
        .all({ ...params, n: pageSize, offset: (page - 1) * pageSize })
    : [];
  const files = mediaBatch(
    ctx,
    'reply_id',
    rows.filter((r) => r.review_status === 'pending'),
  );
  const items = rows.map((row) => ({
    id: row.id,
    topicId: row.hidden ? null : row.topic_id,
    title: row.hidden ? '' : row.title,
    author: { id: ctx.user.id, name: ctx.user.name, role: ctx.user.role, membership: ctx.user.membership },
    body: row.body,
    createdAt: row.created_at,
    updatedAt: row.changed,
    media: files.get(row.id) ?? [],
    reviewStatus: row.review_status,
  }));
  return { items, total, page, pageSize };
}

export function reviewRoute(ctx, method, path, input, page, pageSize) {
  if (path === '/api/my/reviews' && method === 'GET') return myReplies(ctx, page, pageSize);
  requireAdmin(ctx.user);
  if (path === '/api/admin/review/settings') {
    if (method === 'GET') return settings(ctx.db);
    if (method === 'PUT') return configure(ctx.db, input);
  }
  if (path === '/api/admin/review' && method === 'GET') return queue(ctx, page, pageSize);
  const match = /^\/api\/admin\/review\/(topic|reply)\/(\d+)$/.exec(path);
  if (method === 'POST' && match) return decide(ctx, match[1], idOf(match[2]), input);
  missing();
}
