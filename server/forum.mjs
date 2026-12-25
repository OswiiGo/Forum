import { membership, memberships, memberCount } from './membership.mjs';
import { feedSource, profileRoute, toggleRepost, toggleReplyLike } from './social.mjs';
import { publicTopic, publicReply, publicCounts } from './visibility.mjs';
import { enqueue, matchesForReview, myReplies, removeReceipt, reviewRoute } from './review.mjs';
import { mediaBatch, savePost, deletePost } from './media.mjs';
import { moderationFor, moderatorRoute, revokeUser } from './moderators.mjs';
import { defaultSiteName, keyOf, readSite, state, transaction } from './db.mjs';
import {
  bool,
  choice,
  deny,
  fail,
  idOf,
  invalid,
  missing,
  requireAdmin,
  requireUser,
  text,
} from './security.mjs';

const themes = ['ocean', 'forest', 'plum', 'sunset', 'ink', 'sand', 'rose', 'midnight'];
export function siteFields(input) {
  const {
    name = defaultSiteName,
    description = '',
    language = 'en',
    theme = 'ocean',
    registrationOpen = true,
  } = input;
  const legacy = bool(registrationOpen, 'registrationOpen') ? 'open' : 'closed';
  const mode = choice(
    input.registrationMode === undefined ? legacy : input.registrationMode,
    'registrationMode',
    ['open', 'closed', 'invite'],
  );
  return {
    name: text(name, 'name', 2, 60),
    description: text(description, 'description', 0, 240, true),
    language: choice(language, 'language', ['en', 'zh']),
    theme: choice(theme, 'theme', themes),
    registrationOpen: mode !== 'closed',
    registrationMode: mode,
  };
}

const pageSize = 20;
function pageOf(query) {
  const page = idOf(query.get('page') ?? 1, 'page');
  if (page > 1_000_000) invalid('page');
  return page;
}

const search = (query) => text(query.get('q') ?? '', 'q', 0, 120);
const can = ({ user, grants }, category, permission) =>
  user?.role === 'admin' ||
  !!grants?.some((g) => g.categoryId === category && g.permissions.includes(permission));
const canRead = ({ user, grants }, row) =>
  !row.members_only ||
  can({ user, grants }, row.category_id, 'readRestricted') ||
  row.user_id === user?.id ||
  (!!user?.membership && row.required_plan_id === null);

const isAuthor = (user, row) => user.id === row.user_id || user.role === 'admin';
const titleOf = (value) => text(value, 'title', 2, 140);
const bodyOf = (value = '') => text(value, 'body', 0, 20000, true);
function validateCategory(db, value) {
  const id = idOf(value, 'categoryId');
  if (!db.prepare('SELECT 1 FROM categories WHERE id=?').get(id)) invalid('categoryId');
  return id;
}
function requireReadable(ctx, row) {
  if (!canRead(ctx, row)) fail(403, 'membership_required', 'Active membership required.');
}
function requireAction(ctx, topic, resource, permission) {
  requireReadable(ctx, topic);
  if (can(ctx, topic.category_id, permission)) return;
  if (!isAuthor(ctx.user, resource)) deny();
  if (topic.locked) fail(403, 'locked', 'This topic is locked.');
}

// Never select restricted text into response rows for ineligible readers.
// Visibility must also be applied inside the search predicate to avoid leaks.
const visibleTopic = '(t.members_only=0 OR :admin=1 OR t.user_id=:viewer OR (:member=1 AND t.required_plan_id IS NULL))';
function scope(grants, params, prefix) {
  const markers = grants.map(({ categoryId }, i) => {
    const name = prefix + i;
    params[name] = categoryId;
    return ':' + name;
  });
  return 't.category_id IN (' + markers.join(',') + ')';
}
function visibleFor(ctx, params) {
  const grants = ctx.grants?.filter((g) => g.permissions.includes('readRestricted'));
  return grants?.length
    ? '(' + visibleTopic + ' OR ' + scope(grants, params, 'privateCategory') + ')'
    : visibleTopic;
}
const topicColumns = (
  visible = visibleTopic,
  mine = false,
) => `${mine ? 't.review_status' : "CASE WHEN qt.id IS NULL THEN 'published' ELSE 'pending' END"} AS review_status,
  t.id, t.title, t.category_id, t.user_id, t.created_at, t.updated_at,
  t.pinned, t.locked, t.members_only, t.required_plan_id, u.name, u.role,
  CASE WHEN ${visible} THEN t.body ELSE '' END AS body,
  (SELECT COUNT(*) FROM replies r WHERE r.topic_id=t.id AND ${publicReply}) AS replies,
  (SELECT COUNT(*) FROM likes l WHERE l.topic_id=t.id) AS likes,
  EXISTS(SELECT 1 FROM follows f WHERE f.target_id=t.user_id AND f.user_id=:viewer) AS following,
  CASE WHEN ${visible} THEN
    (SELECT COUNT(*) FROM reposts b JOIN users bu ON bu.id=b.user_id AND bu.banned=0 WHERE b.topic_id=t.id)
    ELSE 0 END AS repost_count,
  EXISTS(SELECT 1 FROM reposts b WHERE b.topic_id=t.id AND b.user_id=:viewer) AS reposted,
  EXISTS(SELECT 1 FROM likes l WHERE l.topic_id=t.id AND l.user_id=:viewer) AS liked,
  EXISTS(SELECT 1 FROM saves s WHERE s.topic_id=t.id AND s.user_id=:viewer) AS saved,
  COALESCE((SELECT MAX(r.created_at) FROM replies r WHERE r.topic_id=t.id AND ${publicReply}), t.created_at) AS activity`;
const topicAuthor = ' JOIN users u ON u.id=t.user_id ';
const topicFrom = ' FROM topics t LEFT JOIN review_queue qt ON qt.topic_id=t.id' + topicAuthor;
// Only My topics merges private receipts with real posts. Apply the owner
// predicate in both branches, before search, ordering and pagination.
const myTopicsFrom =
  ` FROM (
  SELECT a.id,a.category_id,a.user_id,a.title,a.body,a.pinned,a.locked,a.members_only,a.required_plan_id,
    a.created_at,a.updated_at,
    CASE WHEN q.id IS NULL THEN 'published' ELSE 'pending' END AS review_status
  FROM topics a LEFT JOIN review_queue q ON q.topic_id=a.id WHERE a.user_id=:viewer
  UNION ALL
  SELECT post_id,category_id,user_id,title,'',0,0,0,NULL,created_at,reviewed_at,'rejected'
  FROM review_rejections WHERE user_id=:viewer AND kind='topic'
) t` + topicAuthor;
const visibility = (user) => ({
  viewer: user?.id ?? 0,
  admin: Number(user?.role === 'admin'),
  member: Number(!!user?.membership),
});

function author(ctx, row, batch) {
  return {
    id: row.user_id,
    name: row.name,
    role: row.role,
    following: !!row.following,
    membership: batch ? (batch.get(row.user_id) ?? null) : membership(ctx.db, row.user_id, false),
  };
}
function topicResult(ctx, row, batch, files) {
  return {
    id: row.id,
    reviewStatus: row.review_status,
    title: row.title,
    body: row.body,
    categoryId: row.category_id,
    author: author(ctx, row, batch),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastActivityAt: row.activity,
    replyCount: row.replies,
    likeCount: row.likes,
    liked: !!row.liked,
    saved: !!row.saved,
    reposted: !!row.reposted,
    repostCount: row.repost_count ?? 0,
    repostedAt: row.reposted_at ?? null,
    repostedBy: row.reposter_id
      ? { id: row.reposter_id, name: row.reposter_name, role: row.reposter_role }
      : null,
    pinned: !!row.pinned,
    locked: !!row.locked,
    membersOnly: !!row.members_only,
    restricted: !canRead(ctx, row),
    media: canRead(ctx, row) ? ((files ?? mediaBatch(ctx, 'topic_id', [row])).get(row.id) ?? []) : [],
  };
}
const replyColumns = `SELECT r.*,u.name,u.role,
  EXISTS(SELECT 1 FROM follows f WHERE f.target_id=r.user_id AND f.user_id=:viewer) AS following,
  (SELECT COUNT(*) FROM reply_likes l WHERE l.reply_id=r.id) AS likes,
  EXISTS(SELECT 1 FROM reply_likes l WHERE l.reply_id=r.id AND l.user_id=:viewer) AS liked`;
const replyFrom = ' FROM replies r JOIN users u ON u.id=r.user_id ';
function replyResult(ctx, row, batch, files) {
  return {
    id: row.id,
    topicId: row.topic_id,
    likeCount: row.likes,
    liked: !!row.liked,
    reviewStatus: row.review_status ?? 'published',
    media: (files ?? mediaBatch(ctx, 'reply_id', [row])).get(row.id) ?? [],
    body: row.body,
    author: author(ctx, row, batch),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
function getTopic(ctx, id, page) {
  const { db, user } = ctx;
  const params = { ...visibility(user), id };
  const columns = topicColumns(visibleFor(ctx, params));
  let row = db
    .prepare('SELECT ' + columns + topicFrom + 'WHERE t.id=:id AND (qt.id IS NULL OR t.user_id=:viewer)')
    .get(params);
  if (!row && user) {
    const receipt = db
      .prepare(
        `SELECT post_id AS id,category_id,user_id,title,created_at,reviewed_at AS updated_at
      FROM review_rejections WHERE post_id=? AND user_id=? AND kind='topic'`,
      )
      .get(id, user.id);
    if (receipt)
      row = {
        ...receipt,
        name: user.name,
        role: user.role,
        body: '',
        review_status: 'rejected',
        activity: receipt.updated_at,
        replies: 0,
        likes: 0,
      };
  }
  if (!row) missing();
  const topic = topicResult(ctx, row);
  if (!page) return { topic };
  const replyPageSize = 50;
  if (topic.reviewStatus !== 'published')
    return { topic, replies: [], myReviews: [], page, pageSize: replyPageSize, total: 0 };
  const myReviews = user && !topic.restricted ? myReplies(ctx, 1, replyPageSize, id).items : [];
  const replyRows = topic.restricted
    ? []
    : db
        .prepare(
          replyColumns +
            replyFrom +
            `WHERE r.topic_id=:id AND ${publicReply} ORDER BY r.id LIMIT :n OFFSET :offset`,
        )
        .all({ viewer: user?.id ?? 0, id, n: replyPageSize, offset: (page - 1) * replyPageSize });
  const batch = memberships(
    db,
    replyRows.map((r) => r.user_id),
  );
  const files = mediaBatch(ctx, 'reply_id', replyRows);
  const replies = replyRows.map((r) => replyResult(ctx, r, batch, files));
  return { topic, replies, myReviews, page, pageSize: replyPageSize, total: topic.replyCount };
}
function topicList(ctx, rows) {
  const batch = memberships(
    ctx.db,
    rows.map((row) => row.user_id),
  );
  const files = mediaBatch(
    ctx,
    'topic_id',
    rows.filter((row) => canRead(ctx, row)),
  );
  return rows.map((row) => topicResult(ctx, row, batch, files));
}

function overview(ctx) {
  const { db, user } = ctx;
  const stats = db.prepare(publicCounts).get();
  stats.members = memberCount(db);

  // All timestamps use UTC ISO strings. Group in SQL to keep result sizes
  // bounded, with one row per populated day and no engine-specific date math.
  const now = Date.now();
  const activity = Array.from({ length: 14 }, (_, i) => ({
    date: new Date(now - (13 - i) * 86400000).toISOString().slice(0, 10),
    users: 0,
    topics: 0,
    replies: 0,
  }));
  const days = new Map(activity.map((day) => [day.date, day]));
  const counts = [
    ['users', 'users a', '1=1'],
    ['topics', 'topics t', publicTopic],
    ['replies', 'replies r JOIN topics t ON t.id=r.topic_id', publicTopic + ' AND ' + publicReply],
  ].map(([metric, from, condition]) => {
    const timestamp =
      metric === 'topics' ? 't.created_at' : metric === 'replies' ? 'r.created_at' : 'a.created_at';
    return `SELECT '${metric}' AS metric, SUBSTR(${timestamp},1,10) AS stamp, COUNT(*) AS n FROM ${from}
      WHERE ${timestamp}>=:start AND ${timestamp}<=:endDate AND ${condition}
      GROUP BY SUBSTR(${timestamp},1,10)`;
  });
  for (const { metric, stamp, n } of db.prepare(counts.join(' UNION ALL ')).all({
    start: activity[0].date,
    endDate: new Date(now).toISOString(),
  })) {
    const day = days.get(stamp);
    if (day) day[metric] = n;
  }
  const recent = topicList(
    ctx,
    db
      .prepare(
        'SELECT ' +
          topicColumns() +
          topicFrom +
          'WHERE qt.id IS NULL ORDER BY activity DESC, t.id DESC LIMIT 6',
      )
      .all(visibility(user)),
  );
  const categories = db
    .prepare(
      `SELECT c.id,c.name,c.color,COUNT(t.id) AS topics FROM categories c
     LEFT JOIN topics t ON t.category_id=c.id AND ${publicTopic} GROUP BY c.id ORDER BY c.id`,
    )
    .all();
  return { stats, activity, recent, categories };
}

function listTopics(ctx, query, filter = 'all', staff = false) {
  const { db, user } = ctx;
  const page = pageOf(query);
  const category = query.has('category') ? idOf(query.get('category'), 'category') : 0;
  const sort = choice(query.get('sort') ?? 'latest', 'sort', [
    'latest',
    'newest',
    'unanswered',
    'popular',
    'mine',
    'saved',
  ]);
  if (sort === 'mine' || sort === 'saved') requireUser(user);
  const params = { ...visibility(user), q: search(query), category };
  const visible = visibleFor(ctx, params);
  const filters = [
    '(:category=0 OR t.category_id=:category)',
    `(:q='' OR instr(lower(t.title),lower(:q)) OR
      (${visible} AND instr(lower(t.body),lower(:q))))`,
  ];
  if (staff && user.role !== 'admin') {
    if (!ctx.grants.length || (category && !ctx.grants.some((g) => g.categoryId === category))) deny();
    filters.push(scope(ctx.grants, params, 'staffCategory'));
  }
  const mine = !staff && sort === 'mine';
  if (!mine) filters.push('qt.id IS NULL');
  if (staff && sort === 'mine') filters.push('t.user_id=:viewer');
  if (sort === 'saved')
    filters.push('EXISTS(SELECT 1 FROM saves s WHERE s.topic_id=t.id AND s.user_id=:viewer)');
  if (filter === 'pinned') filters.push('t.pinned=1');
  if (filter === 'locked') filters.push('t.locked=1');
  if (filter === 'members') filters.push('t.members_only=1');
  if (filter === 'unanswered' || sort === 'unanswered')
    filters.push(`NOT EXISTS(SELECT 1 FROM replies r WHERE r.topic_id=t.id AND ${publicReply})`);
  const where = (mine ? myTopicsFrom : topicFrom) + 'WHERE ' + filters.join(' AND ');
  const order =
    sort === 'newest'
      ? 't.id DESC'
      : sort === 'popular'
        ? '(likes + replies) DESC, activity DESC, t.id DESC'
        : 'activity DESC, t.id DESC';
  const total = db.prepare('SELECT COUNT(*) AS n' + where).get(params).n;
  const topicRows = db
    .prepare(
      'SELECT ' +
        topicColumns(visible, mine) +
        where +
        (mine ? ' ORDER BY t.updated_at DESC, t.id DESC' : ' ORDER BY t.pinned DESC, ' + order) +
        ' LIMIT :n OFFSET :offset',
    )
    .all({ ...params, n: pageSize, offset: (page - 1) * pageSize });
  return { topics: topicList(ctx, topicRows), total, page, pageSize };
}

function listFeed(ctx, query) {
  const page = pageOf(query);
  const params = visibility(ctx.user);
  const visible = visibleFor(ctx, params);
  const { from, order, columns } = feedSource(ctx, query, params, visible, topicFrom);
  const total = ctx.db.prepare('SELECT COUNT(*) AS n' + from).get(params).n;
  const rows = ctx.db
    .prepare('SELECT ' + topicColumns(visible) + columns + from + order + ' LIMIT :n OFFSET :offset')
    .all({ ...params, n: pageSize, offset: (page - 1) * pageSize });
  return { topics: topicList(ctx, rows), total, page, pageSize };
}

function createTopic(ctx, input) {
  const { db, user } = ctx;
  requireUser(user);
  if (user.role === 'admin') deny();
  if (bool(input.membersOnly ?? false, 'membersOnly')) deny();
  const now = new Date().toISOString();
  const title = titleOf(input.title);
  const body = bodyOf(input.body);
  const category = validateCategory(db, input.categoryId);
  const id = savePost(ctx, 'topic_id', null, input.media, body, () => {
    const result = db
      .prepare('INSERT INTO topics(category_id,user_id,title,body,created_at,updated_at) VALUES(?,?,?,?,?,?)')
      .run(category, user.id, title, body, now, now);
    return enqueue(db, 'topic', result.lastInsertRowid, matchesForReview(db, title, body));
  });
  return getTopic(ctx, id);
}

function topicRoute(ctx, id, action, method, input, query) {
  const { db, user } = ctx;
  if (method === 'GET' && !action) return getTopic(ctx, id, pageOf(query));
  requireUser(user);
  if (method === 'POST' && action === 'replies' && user.role === 'admin') deny();
  const row = db
    .prepare(
      'SELECT t.*,q.id AS pending FROM topics t LEFT JOIN review_queue q ON q.topic_id=t.id WHERE t.id=?',
    )
    .get(id);
  const deleting = method === 'DELETE' && !action;
  if (!row && deleting) return removeReceipt(ctx, 'topic', id);
  if (!row) missing();
  if (deleting && (user.id === row.user_id || user.role === 'admin')) {
    deletePost(ctx, 'topics', id);
    return { ok: true };
  }
  if (row.pending) missing();
  if (method === 'POST' && action === 'repost') {
    if (user.role === 'admin') deny();
    toggleRepost(ctx, id, () => requireReadable(ctx, row));
    return getTopic(ctx, id);
  }
  if (method === 'POST' && (action === 'like' || action === 'save')) {
    if (action === 'like' && !canRead(ctx, row))
      fail(403, 'membership_required', 'Active membership required.');
    const table = action === 'like' ? 'likes' : 'saves';
    transaction(db, () => {
      if (!db.prepare('DELETE FROM ' + table + ' WHERE topic_id=? AND user_id=?').run(id, user.id).changes) {
        db.prepare('INSERT INTO ' + table + '(topic_id,user_id) VALUES(?,?)').run(id, user.id);
      }
    });
    return getTopic(ctx, id);
  }
  requireReadable(ctx, row);
  if (method === 'POST' && action === 'replies') {
    if (row.locked) fail(403, 'locked', 'This topic is locked.');
    const now = new Date().toISOString();
    const body = bodyOf(input.body);
    const replyId = savePost(ctx, 'reply_id', null, input.media, body, () => {
      const result = db
        .prepare('INSERT INTO replies(topic_id,user_id,body,created_at,updated_at) VALUES(?,?,?,?,?)')
        .run(id, user.id, body, now, now);
      return enqueue(db, 'reply', result.lastInsertRowid, matchesForReview(db, body));
    });
    return { reply: getReply(ctx, replyId) };
  }
  if (action) missing();
  if (method === 'DELETE') {
    requireAction(ctx, row, row, 'delete');
    deletePost(ctx, 'topics', id);
    return { ok: true };
  }
  if (method !== 'PATCH') missing();
  const category = 'categoryId' in input ? validateCategory(db, input.categoryId) : row.category_id;
  const moving = category !== row.category_id;
  if (moving && user.role !== 'admin') {
    const ownMove = user.id === row.user_id && !row.locked && !row.pinned && !row.members_only;
    if (!ownMove && (!can(ctx, row.category_id, 'move') || !can(ctx, category, 'move'))) deny();
    if (!ownMove && Object.keys(input).some((k) => k !== 'categoryId')) deny();
  }
  if ('title' in input || 'body' in input || 'media' in input) requireAction(ctx, row, row, 'edit');
  const restricted = (key, original, permission) => {
    if (!(key in input)) return original;
    const value = Number(bool(input[key], key));
    if (
      value !== original &&
      user.role !== 'admin' &&
      (!permission || moving || !can(ctx, row.category_id, permission))
    )
      deny();
    return value;
  };
  const title = 'title' in input ? titleOf(input.title) : row.title;
  const body = 'body' in input ? bodyOf(input.body) : row.body;
  const updated =
    title !== row.title || body !== row.body || 'media' in input ? new Date().toISOString() : row.updated_at;
  const membersOnly = restricted('membersOnly', row.members_only);
  if (row.required_plan_id != null && !membersOnly) deny();
  const matches = title !== row.title || body !== row.body ? matchesForReview(db, title, body) : [];
  savePost(ctx, 'topic_id', id, input.media, body, () => {
    db.prepare(
      `UPDATE topics SET title=?,body=?,category_id=?,pinned=?,locked=?,members_only=?,updated_at=? WHERE id=?`,
    ).run(
      title,
      body,
      category,
      restricted('pinned', row.pinned, 'pin'),
      restricted('locked', row.locked, 'lock'),
      membersOnly,
      updated,
      id,
    );
    return enqueue(db, 'topic', id, matches);
  });
  if (matches.length && row.user_id !== user.id) return { topic: { id, reviewStatus: 'pending' } };
  return getTopic(ctx, id);
}

function getReply(ctx, id) {
  return replyResult(
    ctx,
    ctx.db
      .prepare(
        `${replyColumns},
    CASE WHEN q.id IS NULL THEN 'published' ELSE 'pending' END AS review_status
    ${replyFrom} LEFT JOIN review_queue q ON q.reply_id=r.id WHERE r.id=:id`,
      )
      .get({ viewer: ctx.user.id, id }),
  );
}
function replyRoute(ctx, id, method, input, action) {
  if (action && method !== 'POST') missing();
  const { db, user } = ctx;
  requireUser(user);
  const row = db
    .prepare(
      'SELECT r.*,q.id AS pending FROM replies r LEFT JOIN review_queue q ON q.reply_id=r.id WHERE r.id=?',
    )
    .get(id);
  if (!row && method === 'DELETE') return removeReceipt(ctx, 'reply', id);
  if (!row) missing();
  if (method === 'DELETE' && (user.id === row.user_id || user.role === 'admin')) {
    deletePost(ctx, 'replies', id);
    return { ok: true };
  }
  if (row.pending) missing();
  const topic = db.prepare(`SELECT t.* FROM topics t WHERE t.id=? AND ${publicTopic}`).get(row.topic_id);
  if (!topic) missing();
  if (action === 'like') {
    requireReadable(ctx, topic);
    toggleReplyLike(ctx, id);
    return { reply: getReply(ctx, id) };
  }
  requireAction(ctx, topic, row, method === 'DELETE' ? 'deleteReplies' : 'editReplies');
  if (method === 'DELETE') {
    deletePost(ctx, 'replies', id);
    return { ok: true };
  }
  if (method !== 'PATCH') missing();
  const body = 'body' in input ? bodyOf(input.body) : row.body;
  const matches = body !== row.body ? matchesForReview(db, body) : [];
  savePost(ctx, 'reply_id', id, input.media, body, () => {
    db.prepare('UPDATE replies SET body=?,updated_at=? WHERE id=?').run(body, new Date().toISOString(), id);
    return enqueue(db, 'reply', id, matches);
  });
  if (matches.length && row.user_id !== user.id)
    return { reply: { id, topicId: row.topic_id, reviewStatus: 'pending' } };
  return { reply: getReply(ctx, id) };
}

function categoryRoute({ db, user }, id, method, input) {
  requireAdmin(user);
  const current = id ? db.prepare('SELECT * FROM categories WHERE id=?').get(id) : {};
  if (!current) missing();
  if (id && method === 'DELETE') {
    if (db.prepare('SELECT 1 FROM topics WHERE category_id=?').get(id)) {
      fail(409, 'category_not_empty', 'Move the topics before deleting this category.');
    }
    if (!db.prepare('SELECT 1 FROM categories WHERE id!=?').get(id)) {
      fail(409, 'last_category', 'Keep at least one category.');
    }
    db.prepare('DELETE FROM categories WHERE id=?').run(id);
  } else if ((id && method === 'PATCH') || (!id && method === 'POST')) {
    const fields = { description: '', color: '#3372D6', ...current, ...input };
    const name = text(fields.name, 'name', 1, 40);
    const description = text(fields.description, 'description', 0, 240, true);
    const color = text(fields.color, 'color', 7, 7);
    if (!/^#[a-f\d]{6}$/i.test(color)) invalid('color');
    const key = keyOf(name);
    if (db.prepare('SELECT 1 FROM categories WHERE name_key=? AND id!=?').get(key, id)) {
      fail(409, 'category_exists', 'Choose a different category name.', 'name');
    }
    if (id)
      db.prepare('UPDATE categories SET name=?,name_key=?,description=?,color=? WHERE id=?').run(
        name,
        key,
        description,
        color,
        id,
      );
    else
      db.prepare('INSERT INTO categories(name,name_key,description,color) VALUES(?,?,?,?)').run(
        name,
        key,
        description,
        color,
      );
  } else missing();
  return state(db, user);
}

function membershipRoute({ db, user }, id, method, input) {
  requireAdmin(user);
  if (method !== 'PUT' && method !== 'DELETE') missing();
  const days = input.days === undefined ? 30 : input.days;
  if (
    Object.keys(input).some((key) => method === 'DELETE' || key !== 'days') ||
    !Number.isInteger(days) ||
    days < 1 ||
    days > 3650
  )
    invalid('days');

  return transaction(db, () => {
    const target = db.prepare('SELECT role,banned FROM users WHERE id=?').get(id);
    if (!target) missing();
    if (target.role !== 'member' || (target.banned && method !== 'DELETE')) deny();
    const current = membership(db, id);
    db.prepare('DELETE FROM memberships WHERE user_id=?').run(id);
    if (method === 'DELETE') return { membership: null };
    const start = current ? Date.parse(current.expiresAt) : Date.now();
    const expiresAt = new Date(start + days * 86400000).toISOString();
    db.prepare('INSERT INTO memberships(user_id,expires_at) VALUES(?,?)').run(id, expiresAt);
    return { membership: membership(db, id) };
  });
}

function userRoute({ db, user }, id, method, input, query) {
  requireAdmin(user);
  if (method === 'GET' && !id) {
    const page = pageOf(query);
    const q = keyOf(search(query));
    const from = ' FROM users WHERE instr(name_key,:q) OR instr(email,:q)';
    const total = db.prepare('SELECT COUNT(*) AS n' + from).get({ q }).n;
    const userRows = db
      .prepare(
        'SELECT id,name,role,email,banned,created_at AS createdAt' +
          from +
          ' ORDER BY id DESC LIMIT :n OFFSET :offset',
      )
      .all({ q, n: pageSize, offset: (page - 1) * pageSize });
    const batch = memberships(
      db,
      userRows.map((row) => row.id),
      true,
    );
    const users = userRows.map((row) => ({
      ...row,
      banned: !!row.banned,
      membership: batch.get(row.id) ?? null,
    }));
    return { users, total, page, pageSize };
  }
  if (method !== 'PATCH' || !id) missing();
  const target = db.prepare('SELECT role FROM users WHERE id=?').get(id);
  if (!target) missing();
  if (target.role === 'admin') deny();
  const banned = bool(input.banned, 'banned');
  transaction(db, () => {
    db.prepare('UPDATE users SET banned=? WHERE id=?').run(Number(banned), id);
    if (banned) {
      revokeUser(db, id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
    }
  });
  return { ok: true };
}

export function serveAttachment(ctx, req, res, id) {
  ctx.grants = moderationFor(ctx.db, ctx.user);
  return ctx.media.serve(req, res, id, (row) => {
    if (ctx.user?.role === 'admin') return true;
    if (row.pending_reply) return row.reply_author === ctx.user?.id;
    if (row.pending_topic) return !row.reply_author && row.user_id === ctx.user?.id;
    return canRead(ctx, row);
  });
}

export function forumRoute(ctx, method, path, query, input) {
  const grant = /^\/api\/admin\/memberships\/(\d+)$/.exec(path);
  if (grant) return membershipRoute(ctx, idOf(grant[1]), method, input);
  if (path === '/api/my/reviews' || path.startsWith('/api/admin/review'))
    return reviewRoute(ctx, method, path, input, pageOf(query), pageSize);
  if (/^\/api\/admin\/moderators(?:\/(?:candidates|[0-9]+))?$/.test(path))
    return moderatorRoute(ctx, method, path, query, input);
  ctx.grants = moderationFor(ctx.db, ctx.user);
  if (method === 'GET' && path === '/api/feed') return listFeed(ctx, query);
  const profile = /^\/api\/profiles\/(\d+)(?:\/(followers|following|follow))?$/.exec(path);
  if (profile) {
    const params = visibility(ctx.user);
    return profileRoute(
      ctx,
      method,
      idOf(profile[1]),
      profile[2],
      pageOf(query),
      pageSize,
      params,
      visibleFor(ctx, params),
    );
  }
  if (method === 'GET' && (path === '/api/admin/overview' || path === '/api/admin/topics')) {
    requireUser(ctx.user);
    if (path === '/api/admin/overview') {
      requireAdmin(ctx.user);
      return overview(ctx);
    }
    const filter = choice(query.get('filter') ?? 'all', 'filter', [
      'all',
      'pinned',
      'locked',
      'unanswered',
      'members',
    ]);
    return listTopics(ctx, query, filter, true);
  }
  if (path === '/api/topics' && method === 'GET') return listTopics(ctx, query);
  if (path === '/api/topics' && method === 'POST') return createTopic(ctx, input);
  const topic = /^\/api\/topics\/(\d+)(?:\/(replies|like|save|repost))?$/.exec(path);
  if (topic) return topicRoute(ctx, idOf(topic[1]), topic[2], method, input, query);
  const reply = /^\/api\/replies\/(\d+)(?:\/(like))?$/.exec(path);
  if (reply) return replyRoute(ctx, idOf(reply[1]), method, input, reply[2]);
  const admin = /^\/api\/(categories|users)(?:\/(\d+))?$/.exec(path);
  if (admin) {
    const id = admin[2] ? idOf(admin[2]) : 0;
    return admin[1] === 'categories'
      ? categoryRoute(ctx, id, method, input)
      : userRoute(ctx, id, method, input, query);
  }
  if (path === '/api/settings' && method === 'PATCH') {
    const { db, user } = ctx;
    requireAdmin(user);
    const current = readSite(db);
    const patch = { ...current, ...input };
    // A legacy client resending an unchanged true flag must not disable invite checks.
    if (
      !('registrationMode' in input) &&
      'registrationOpen' in input &&
      input.registrationOpen !== current.registrationOpen
    ) {
      patch.registrationMode = input.registrationOpen ? 'open' : 'closed';
    }
    const site = siteFields(patch);
    db.prepare(
      'UPDATE site SET name=?,description=?,language=?,theme=?,registration_open=?,registration_mode=? WHERE id=1',
    ).run(
      site.name,
      site.description,
      site.language,
      site.theme,
      Number(site.registrationOpen),
      site.registrationMode,
    );
    return state(db, user);
  }
  missing();
}
