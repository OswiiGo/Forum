import { keyOf, transaction } from './db.mjs';
import { deny, fail, idOf, invalid, missing, requireUser, text } from './security.mjs';

// These bit positions persist across releases. Append new permissions, never reorder.
const names = [
  'pin',
  'lock',
  'edit',
  'delete',
  'move',
  'editReplies',
  'deleteReplies',
  'delegate',
  'readRestricted',
];
const bit = (key) => 1 << names.indexOf(key);
const delegate = bit('delegate');
const all = (1 << names.length) - 1;
const permissions = (bits) => names.filter((_, i) => bits & (1 << i));
function parsePermissions(list) {
  if (!Array.isArray(list) || !list.length || list.length > names.length) invalid('permissions');
  let bits = 0;
  for (const name of list) {
    if (!names.includes(name) || bits & bit(name)) invalid('permissions');
    bits |= bit(name);
  }
  return bits;
}

export function moderationFor(db, user) {
  if (!user || user.role !== 'member' || user.banned) return [];
  return db
    .prepare('SELECT category_id,permission_bits FROM moderator_grants WHERE user_id=? ORDER BY category_id')
    .all(user.id)
    .map((row) => ({ categoryId: row.category_id, permissions: permissions(row.permission_bits) }));
}

const size = 20;
function paging(query) {
  const page = idOf(query.get('page') ?? 1, 'page');
  if (page > 1000000) invalid('page');
  return { page, pageSize: size };
}
const grantFields = `SELECT m.id,m.category_id,m.user_id,m.grantor_id,m.permission_bits,u.name AS user_name,
    g.name AS grantor_name,g.role AS grantor_role,parent.permission_bits AS parent_bits
    FROM moderator_grants m JOIN users u ON u.id=m.user_id JOIN users g ON g.id=m.grantor_id
    LEFT JOIN moderator_grants parent ON parent.category_id=m.category_id AND parent.user_id=m.grantor_id`;
function single(db, id, user) {
  const row = db.prepare(grantFields + ' WHERE m.id=?').get(id);
  // A failed lookup must not reveal whether a grant outside a delegate's scope exists.
  if (user.role !== 'admin' && row?.grantor_id !== user.id) deny();
  if (!row) missing();
  return row;
}
const allowed = (row) => (row.grantor_role === 'admin' ? all : (row.parent_bits ?? 0));
function describe(user, row, descendants = 0) {
  return {
    id: row.id,
    categoryId: row.category_id,
    user: { id: row.user_id, name: row.user_name },
    grantor: { id: row.grantor_id, name: row.grantor_name },
    permissions: permissions(row.permission_bits),
    allowedPermissions: permissions(allowed(row)),
    canManage: user.role === 'admin' || row.grantor_id === user.id,
    descendants,
  };
}

// Immutable parent and category, unique (user, category) and increasing ids
// make each category a forest. Load only links (no account data) and traverse
// iteratively so long chains don't depend on recursive SQL or call-stack limits.
function links(db, categoryIds, minimumId) {
  if (!categoryIds.length) return [];
  return db
    .prepare(
      `SELECT id,user_id,grantor_id,category_id,permission_bits FROM moderator_grants
      WHERE category_id IN (${categoryIds.map(() => '?').join(',')}) AND id>? ORDER BY id`,
    )
    .all(...categoryIds, minimumId);
}
const key = (cat, user) => cat + ':' + user;
function describePage(db, user, rows) {
  const branches = rows.filter((r) => r.permission_bits & delegate);
  const counts = new Map();
  if (branches.length) {
    const categories = [...new Set(branches.map((r) => r.category_id))];
    const first = Math.min(...branches.map((r) => r.id));
    for (const row of links(db, categories, first).reverse()) {
      const parent = key(row.category_id, row.grantor_id);
      counts.set(
        parent,
        (counts.get(parent) || 0) + 1 + (counts.get(key(row.category_id, row.user_id)) || 0),
      );
    }
  }
  return rows.map((row) => describe(user, row, counts.get(key(row.category_id, row.user_id))));
}

function scope(db, user, category) {
  if (user.role === 'admin') return all;
  const bits = db
    .prepare('SELECT permission_bits FROM moderator_grants WHERE user_id=? AND category_id=?')
    .get(user.id, category)?.permission_bits;
  if (!(bits & delegate)) deny();
  return bits;
}

function list(db, user, query) {
  const { page, pageSize } = paging(query);
  const category = query.has('category') ? idOf(query.get('category'), 'category') : 0;
  if (category) scope(db, user, category);
  const params = { category };
  let where = ' WHERE (:category=0 OR m.category_id=:category)';
  if (user.role !== 'admin') {
    if (
      !db
        .prepare('SELECT 1 FROM moderator_grants WHERE user_id=? AND (permission_bits & ?)<>0 LIMIT 1')
        .get(user.id, delegate)
    )
      deny();
    where += ` AND EXISTS (SELECT 1 FROM moderator_grants access_grant
     WHERE access_grant.category_id=m.category_id AND access_grant.user_id=:viewer
     AND (access_grant.permission_bits & :delegate)<>0)`;
    Object.assign(params, { viewer: user.id, delegate });
  }
  const total = db.prepare('SELECT COUNT(*) AS n FROM moderator_grants m' + where).get(params).n;
  const rows = db
    .prepare(grantFields + where + ' ORDER BY m.id DESC LIMIT :n OFFSET :offset')
    .all({ ...params, n: size, offset: (page - 1) * size });
  return { grants: describePage(db, user, rows), page, pageSize, total };
}

function candidates(db, user, query) {
  const category = idOf(query.get('category'), 'category');
  scope(db, user, category);
  if (!db.prepare('SELECT 1 FROM categories WHERE id=?').get(category)) invalid('category');
  const { page, pageSize } = paging(query);
  // Search public names only. Same predicate as the users search across engines.
  const params = { category, q: keyOf(text(query.get('q') ?? '', 'q', 0, 120)) };
  const where = ` FROM users u WHERE u.role='member' AND u.banned=0 AND instr(name_key,:q)
    AND NOT EXISTS(SELECT 1 FROM moderator_grants m WHERE m.user_id=u.id AND m.category_id=:category)`;
  const total = db.prepare('SELECT COUNT(*) AS n' + where).get(params).n;
  const users = db
    .prepare('SELECT u.id,u.name' + where + ' ORDER BY u.id LIMIT :n OFFSET :offset')
    .all({ ...params, n: size, offset: (page - 1) * size })
    .map(({ id, name }) => ({ id, name }));
  return { users, total, page, pageSize };
}

// A child's rights were a subset of its parent's before this change. A
// reduction therefore propagates as one intersection over the whole branch.
// Gaining a permission never silently grants it to any child.
function updateBranch(db, root, bits) {
  const remove = [],
    reduce = [];
  let kept = 0;
  if (root.permission_bits & delegate) {
    const branch = new Set([root.user_id]);
    for (const row of links(db, [root.category_id], root.id)) {
      if (!branch.has(row.grantor_id)) continue;
      branch.add(row.user_id);
      const next = bits & delegate ? bits & row.permission_bits : 0;
      if (!next) remove.push(row.id);
      else {
        kept++;
        if (next !== row.permission_bits) reduce.push(row.id);
      }
    }
  }
  if (!bits) remove.push(root.id);
  else db.prepare('UPDATE moderator_grants SET permission_bits=? WHERE id=?').run(bits, root.id);
  for (const [ids, sql, parameters] of [
    [remove, 'DELETE FROM moderator_grants', []],
    [reduce, 'UPDATE moderator_grants SET permission_bits=permission_bits & ?', [bits]],
  ]) {
    for (let i = 0; i < ids.length; i += 200) {
      const batch = ids.slice(i, i + 200);
      db.prepare(sql + ' WHERE id IN (' + batch.map(() => '?').join(',') + ')').run(...parameters, ...batch);
    }
  }
  return kept;
}

// Called inside the same transaction that suspends a user and ends their sessions.
export function revokeUser(db, userId) {
  const grants = db
    .prepare('SELECT id,user_id,category_id,permission_bits FROM moderator_grants WHERE user_id=?')
    .all(userId);
  for (const row of grants) updateBranch(db, row, 0);
}

function create(db, user, input) {
  for (const field of ['categoryId', 'userId']) {
    if (!['string', 'number'].includes(typeof input[field])) invalid(field);
  }
  const category = idOf(input.categoryId, 'categoryId');
  const limit = scope(db, user, category);
  const target = idOf(input.userId, 'userId');
  const bits = parsePermissions(input.permissions);
  if (target === user.id || bits & ~limit) deny();
  if (!db.prepare('SELECT 1 FROM categories WHERE id=?').get(category)) invalid('categoryId');
  const account = db.prepare('SELECT role,banned FROM users WHERE id=?').get(target);
  if (!account || account.role !== 'member' || account.banned) invalid('userId');
  if (db.prepare('SELECT 1 FROM moderator_grants WHERE user_id=? AND category_id=?').get(target, category))
    fail(409, 'moderator_exists', 'This user is already a moderator of this category.', 'userId');
  const id = db
    .prepare('INSERT INTO moderator_grants(user_id,grantor_id,category_id,permission_bits) VALUES(?,?,?,?)')
    .run(target, user.id, category, bits).lastInsertRowid;
  return { grant: describe(user, single(db, id, user)) };
}

function change(db, user, id, method, input) {
  const row = single(db, id, user);
  scope(db, user, row.category_id);
  if (method === 'DELETE') {
    updateBranch(db, row, 0);
    return { ok: true };
  }
  const bits = parsePermissions(input.permissions);
  if (bits & ~allowed(row)) deny();
  const descendants = updateBranch(db, row, bits);
  return { grant: describe(user, { ...row, permission_bits: bits }, descendants) };
}

export function moderatorRoute({ db, user }, method, path, query, input = {}) {
  requireUser(user);
  if (user.banned) deny();
  const route = '/api/admin/moderators';
  if (method === 'GET' && path === route) return list(db, user, query);
  if (method === 'GET' && path === route + '/candidates') return candidates(db, user, query);
  if (method === 'POST' && path === route) {
    for (const k of Object.keys(input))
      if (!['categoryId', 'userId', 'permissions'].includes(k)) invalid('grant');
    return transaction(db, () => create(db, user, input));
  }
  const match = /^\/api\/admin\/moderators\/(\d+)$/.exec(path);
  if (match && ['PATCH', 'DELETE'].includes(method)) {
    if (Object.keys(input).some((k) => method === 'DELETE' || k !== 'permissions')) invalid('grant');
    return transaction(db, () => change(db, user, idOf(match[1]), method, input));
  }
  missing();
}
