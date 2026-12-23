import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture } from './http-fixture.mjs';
import { DatabaseSync } from 'node:sqlite';
import { initialize, insertUser } from '../server/db.mjs';
import { moderationFor, moderatorRoute } from '../server/moderators.mjs';

const route = '/api/admin/moderators';
const profile = (n) => ({
  username: 'User ' + n,
  email: 'account' + n + '@example.test',
  password: randomUUID(),
});
const rights = [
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

function forum(t, count = 9) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=ON');
  initialize(
    db,
    { name: 'Forum', description: '', language: 'en', theme: 'ocean', registrationOpen: true },
    profile(1),
    randomUUID(),
  );
  for (let i = 2; i <= count; i++) insertUser(db, profile(i), randomUUID(), 'member');
  const account = (id) => (id ? { id, role: id === 1 ? 'admin' : 'member' } : null);
  const send = (as, method, path = '', input = {}, search = '') =>
    moderatorRoute({ db, user: account(as) }, method, route + path, new URLSearchParams(search), input);
  const grant = (as, userId, permissions, categoryId = 1) =>
    send(as, 'POST', '', { userId, categoryId, permissions }).grant;
  const edit = (as, id, permissions) => send(as, 'PATCH', '/' + id, { permissions }).grant;
  const remove = (as, id) => send(as, 'DELETE', '/' + id);
  const list = (as, search = '') => send(as, 'GET', '', {}, search);
  const scopes = (id) => moderationFor(db, account(id));
  return { db, send, grant, edit, remove, list, scopes };
}

test('delegation caps each category independently and preserves grant ownership', (t) => {
  const { db, send, grant, edit, remove, list, scopes } = forum(t);
  assert.deepEqual(scopes(0), []);
  assert.deepEqual(scopes(1), []);
  assert.throws(() => list(0), { status: 401 });
  assert.throws(() => list(2), { status: 403 });
  const first = grant(1, 2, ['pin', 'delegate']);
  const peer = grant(1, 3, rights);
  grant(1, 2, ['delete'], 2);
  grant(1, 3, ['delete', 'delegate'], 2);
  const child = grant(2, 4, ['pin', 'delegate']);
  const grandchild = grant(4, 5, ['pin']);
  const permissions = ['pin', 'delegate'];
  assert.deepEqual(scopes(2), [
    { categoryId: 1, permissions },
    { categoryId: 2, permissions: ['delete'] },
  ]);
  assert.deepEqual(child.allowedPermissions, permissions);
  assert.equal(list(2).total, 4);
  assert.equal(list(2).grants.find((x) => x.id === first.id).descendants, 2);
  assert.deepEqual(
    list(2)
      .grants.filter((g) => g.canManage)
      .map((g) => g.id),
    [child.id],
  );
  assert.throws(() => list(2, 'category=2'), { status: 403 });
  assert.throws(() => grant(2, 6, ['pin'], 2), { status: 403 });
  assert.throws(() => grant(2, 6, ['delete']), { status: 403 });
  assert.throws(() => grant(2, 6, ['readRestricted']), { status: 403 });
  assert.throws(() => grant(2, 2, ['pin']), { status: 403 });
  assert.throws(() => grant(2, 1, ['pin']), { status: 400 });
  assert.throws(() => grant(2, 3, ['pin']), { status: 409 });
  assert.throws(() => grant(4, 2, ['pin']), { status: 409 });
  assert.throws(() => grant(5, 6, ['pin']), { status: 403 });
  assert.throws(() => edit(1, child.id, rights), { status: 403 });
  assert.throws(() => edit(2, child.id, ['lock']), { status: 403 });
  for (const id of [first.id, peer.id, grandchild.id]) {
    assert.throws(() => edit(2, id, ['pin']), { status: 403 });
    assert.throws(() => remove(2, id), { status: 403 });
  }
  assert.throws(() => edit(4, first.id, ['pin']), { status: 403 });
  assert.throws(() => remove(3, child.id), { status: 403 });
  assert.throws(() => send(2, 'PATCH', '/' + child.id, { permissions, userId: 8 }), { status: 400 });
  assert.throws(() => send(2, 'POST', '', { permissions, userId: 8, categoryId: 1, grantorId: 1 }), {
    status: 400,
  });
  for (const bad of [
    null,
    {},
    [],
    ['pin', 'pin'],
    ['admin'],
    ['ban'],
    ['delegate', 'promoteAdmin'],
    ['__proto__'],
  ])
    assert.throws(() => grant(1, 8, bad), { status: 400 });
  for (const target of [null, [], [7], 0, 1.2, 9999])
    assert.throws(() => grant(1, target, ['pin']), { status: 400 });
  assert.throws(() => grant(1, 8, ['pin'], 999), { status: 400 });
  assert.equal(list(1).total, 6);
  db.prepare('DELETE FROM categories WHERE id=?').run(1);
  assert.deepEqual(scopes(2), [{ categoryId: 2, permissions: ['delete'] }]);
  assert.equal(list(1).total, 2);
});

test('narrowing a parent updates every branch atomically and never restores removed rights implicitly', (t) => {
  const { db, grant, edit, remove, list, scopes } = forum(t);
  const root = grant(1, 2, rights);
  const child = grant(2, 3, ['pin', 'lock', 'delegate']);
  grant(3, 4, ['pin', 'delegate']);
  grant(4, 5, ['pin']);
  grant(3, 6, ['lock']);
  grant(2, 7, ['readRestricted']);
  grant(1, 8, ['delegate']);
  grant(8, 9, ['delegate']);
  grant(1, 3, ['pin'], 2);
  const before = list(1);
  db.exec(
    "CREATE TRIGGER fail_change BEFORE DELETE ON moderator_grants BEGIN SELECT RAISE(ABORT,'test rollback'); END",
  );
  assert.throws(() => edit(1, root.id, ['pin', 'delegate']), /test rollback/);
  assert.deepEqual(list(1), before);
  db.exec('DROP TRIGGER fail_change');
  assert.equal(edit(1, root.id, ['pin', 'delegate']).descendants, 3);
  assert.deepEqual(scopes(3), [
    { categoryId: 1, permissions: ['pin', 'delegate'] },
    { categoryId: 2, permissions: ['pin'] },
  ]);
  assert.deepEqual(scopes(6), []);
  assert.deepEqual(scopes(7), []);
  edit(1, root.id, rights);
  assert.deepEqual(scopes(6), []);
  assert.deepEqual(scopes(3)[0].permissions, ['pin', 'delegate']);
  assert.equal(edit(2, child.id, ['pin']).descendants, 0);
  assert.deepEqual(scopes(4), []);
  assert.deepEqual(scopes(5), []);
  remove(1, root.id);
  assert.deepEqual(scopes(3), [{ categoryId: 2, permissions: ['pin'] }]);
  assert.deepEqual(scopes(9), [{ categoryId: 1, permissions: ['delegate'] }]);
  assert.equal(list(1).total, 3);
});

test('moderator candidate search exposes only eligible public names and paginates independently by category', (t) => {
  const { db, grant, send, list } = forum(t, 45);
  const candidates = (id, query) => send(id, 'GET', '/candidates', {}, query);
  grant(1, 2, ['delegate']);
  grant(1, 3, ['pin']);
  grant(1, 4, ['pin'], 2);
  db.exec('UPDATE users SET banned=1 WHERE id=5');
  assert.throws(() => grant(1, 5, ['pin']), { status: 400 });
  assert.throws(() => candidates(3, 'category=1'), { status: 403 });
  assert.throws(() => candidates(2, 'category=2'), { status: 403 });
  assert.throws(() => candidates(1, ''), { status: 400 });
  assert.throws(() => list(1, 'page=0'), { status: 400 });
  const page = candidates(2, 'category=1');
  assert.equal(page.pageSize, 20);
  assert.equal(page.total, 41);
  assert.deepEqual(page.users[0], { id: 4, name: 'User 4' });
  assert.deepEqual(candidates(2, 'category=1&page=3').users, [{ id: 45, name: 'User 45' }]);
  assert.deepEqual(candidates(2, 'category=1&q=USER+44').users, [{ id: 44, name: 'User 44' }]);
  assert.equal(candidates(2, 'category=1&q=account44').total, 0);
  for (let i = 6; i <= 45; i++) grant(2, i, ['delegate']);
  const last = list(2, 'category=1&page=3');
  assert.equal(last.total, 42);
  assert.equal(last.grants.length, 2);
  assert.equal(last.grants.at(-1).descendants, 40);
});

test('moderation survives restart and suspending a grantor revokes descendants', async (t) => {
  const app = await fixture(t);
  const admin = app.client(),
    moderator = app.client(),
    deputy = app.client(),
    guest = app.client();
  const url = 'admin/moderators';
  const setup = await admin.post('setup', { name: 'Existing Forum', ...profile(1) });
  const parent = (await moderator.post('register', profile(2))).user;
  const child = (await deputy.post('register', profile(3))).user;
  const { topic } = await deputy.post('topics', {
    categoryId: 1,
    title: 'My topic',
    body: 'Existing content',
  });
  assert.deepEqual((await moderator.get('state')).moderation, []);
  await guest.get(url, 401);
  await deputy.get(url, 403);
  await admin.post(url, { categoryId: 1, userId: parent.id, permissions: ['pin', 'delegate'] });
  await moderator.post(url, { categoryId: 1, userId: child.id, permissions: ['pin'] });
  await moderator.get('users', 403);

  await app.restart();
  assert.deepEqual((await admin.get('state')).site, setup.site);
  assert.equal((await guest.get('topics/' + topic.id)).topic.body, topic.body);
  assert.deepEqual((await deputy.get('state')).moderation, [{ categoryId: 1, permissions: ['pin'] }]);
  assert.equal((await deputy.get('admin/topics')).total, 1);
  await admin.patch('users/' + parent.id, { banned: true });
  assert.equal((await moderator.get('state')).user, null);
  assert.deepEqual((await deputy.get('state')).moderation, []);
  await deputy.get('admin/topics', 403);
  assert.equal((await admin.get(url)).total, 0);
  await admin.patch('users/' + parent.id, { banned: false });
  assert.equal((await admin.get(url)).total, 0);
});
