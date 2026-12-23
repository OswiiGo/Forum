import { membership, memberships } from './membership.mjs';
import { transaction } from './db.mjs';
import { choice, idOf, invalid, missing, requireUser } from './security.mjs';
import { publicTopic } from './visibility.mjs';

export function toggleRepost({ db, user }, topic, checkReader) {
  transaction(db, () => {
    // Allow taking back an old repost after a change of membership.
    if (db.prepare('DELETE FROM reposts WHERE user_id=? AND topic_id=?').run(user.id, topic).changes) return;
    checkReader();
    db.prepare('INSERT INTO reposts(topic_id,user_id,created_at) VALUES(?,?,?)').run(
      topic,
      user.id,
      new Date().toISOString(),
    );
  });
}

export function toggleReplyLike({ db, user }, reply) {
  transaction(db, () => {
    if (!db.prepare('DELETE FROM reply_likes WHERE user_id=? AND reply_id=?').run(user.id, reply).changes)
      db.prepare('INSERT INTO reply_likes(reply_id,user_id) VALUES(?,?)').run(reply, user.id);
  });
}

function profileUser(db, id) {
  const user = db.prepare('SELECT id,name,role,created_at FROM users WHERE id=? AND banned=0').get(id);
  if (!user) missing();
  return user;
}

function connections({ db, user }, id, direction, page, pageSize) {
  const [owner, member] = direction === 'followers' ? ['target_id', 'user_id'] : ['user_id', 'target_id'];
  const from = ` FROM follows f JOIN users u ON u.id=f.${member} AND u.banned=0 WHERE f.${owner}=?`;
  const total = db.prepare('SELECT COUNT(*) AS n' + from).get(id).n;
  const rows = db
    .prepare(
      `SELECT u.id,u.name,u.role, EXISTS(
        SELECT 1 FROM follows m WHERE m.user_id=? AND m.target_id=u.id) AS following
     ${from} ORDER BY f.created_at DESC,u.id DESC LIMIT ? OFFSET ?`,
    )
    .all(user?.id ?? 0, id, pageSize, (page - 1) * pageSize);
  const batch = memberships(
    db,
    rows.map((r) => r.id),
  );
  const users = rows.map((row) => ({
    ...row,
    following: !!row.following,
    membership: batch.get(row.id) ?? null,
  }));
  return { users, total, page, pageSize };
}

export function profileRoute(ctx, method, id, action, page, pageSize, params, visible) {
  const { db, user } = ctx;
  if (method === 'POST') requireUser(user);
  const person = profileUser(db, id);
  if (method === 'GET' && (action === 'followers' || action === 'following'))
    return connections(ctx, id, action, page, pageSize);
  if (action === 'follow' && method === 'POST') {
    if (user.id === id) invalid('userId');
    transaction(db, () => {
      if (!db.prepare('DELETE FROM follows WHERE user_id=? AND target_id=?').run(user.id, id).changes)
        db.prepare('INSERT INTO follows(user_id,target_id,created_at) VALUES(?,?,?)').run(
          user.id,
          id,
          new Date().toISOString(),
        );
    });
  } else if (method !== 'GET' || action) missing();

  // Membership rules also apply to a person's repost count, even if the
  // original author has allowed the title itself to be listed publicly.
  const counts = db
    .prepare(
      `SELECT
    EXISTS(SELECT 1 FROM follows WHERE user_id=:viewer AND target_id=:person) AS following,
    (SELECT COUNT(*) FROM follows f JOIN users u ON u.id=f.user_id WHERE u.banned=0 AND f.target_id=:person) AS followers,
    (SELECT COUNT(*) FROM follows f JOIN users u ON u.id=f.target_id WHERE u.banned=0 AND f.user_id=:person) AS following_count,
    (SELECT COUNT(*) FROM topics t WHERE t.user_id=:person AND ${publicTopic}) AS topics,
    (SELECT COUNT(*) FROM reposts b JOIN topics t ON t.id=b.topic_id
       WHERE b.user_id=:person AND ${publicTopic} AND ${visible}) AS reposts`,
    )
    .get({ ...params, person: id });
  return {
    profile: {
      id,
      name: person.name,
      role: person.role,
      createdAt: person.created_at,
      membership: membership(db, id, false),
      following: !!counts.following,
      followerCount: counts.followers,
      followingCount: counts.following_count,
      topicCount: counts.topics,
      repostCount: counts.reposts,
    },
  };
}

// Rank only reposts in the requested social circle, then join the original.
// No copy of the title, content, media or permissions is made when reposting.
// Count and page use exactly the same predicates, including the viewer check.
export function feedSource(ctx, query, params, visible, topicFrom) {
  const scope = choice(query.get('scope') ?? 'all', 'scope', ['all', 'following']);
  const profile = query.has('userId');
  if (profile && scope === 'following') invalid('scope');
  if (profile) {
    params.person = idOf(query.get('userId'), 'userId');
    profileUser(ctx.db, params.person);
  }
  if (scope === 'following') requireUser(ctx.user);
  const filter = (author) =>
    profile
      ? author + '=:person'
      : scope === 'following'
        ? `EXISTS(SELECT 1 FROM follows f WHERE f.user_id=:viewer AND f.target_id=${author})`
        : '1=1';
  const from =
    topicFrom +
    `LEFT JOIN (
      SELECT b.topic_id,b.user_id,b.created_at,v.name,v.role,
        ROW_NUMBER() OVER(PARTITION BY b.topic_id ORDER BY b.created_at DESC,b.user_id DESC) AS row_num
      FROM reposts b JOIN users v ON v.id=b.user_id AND v.banned=0 WHERE ${filter('b.user_id')}
    ) boost ON boost.topic_id=t.id AND boost.row_num=1 AND ${visible}
    WHERE qt.id IS NULL AND (boost.user_id IS NOT NULL OR (u.banned=0 AND ${filter('t.user_id')}))`;
  const columns = `,boost.user_id AS reposter_id,boost.created_at AS reposted_at,
                   boost.name AS reposter_name,boost.role AS reposter_role`;
  const order = ' ORDER BY COALESCE(boost.created_at,t.created_at) DESC,t.id DESC';
  return { from, columns, order };
}
