import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draft, fixture, member, newWriter, owner } from './http-fixture.mjs';

const memberships = 'admin/memberships/';
const entry = memberships + '2';
const day = 86_400_000;

async function setup(t) {
  const app = await fixture(t);
  const admin = app.client();
  const user = app.client();
  await admin.post('setup', owner);
  await user.post('register', member);
  return { app, admin, user, guest: app.client() };
}

test('the shared installation keeps all data in place and exposes no checkout or activation routes', async (t) => {
  const { app, admin, guest } = await setup(t);
  for (const viewer of [guest, admin]) {
    const state = await viewer.get('state');
    assert.equal(state.edition, 'free');
    for (const path of ['merchant', 'license', 'payments/config', 'payments/admin'])
      await viewer.get(path, 404);
    for (const path of ['merchant', 'license']) await viewer.put(path, {}, 404);
    await viewer.post('payments/checkout', {}, 404);
  }
  assert.equal(app.db.prepare('PRAGMA user_version').get().user_version, 6);
  assert.equal(app.db.prepare('PRAGMA application_id').get().application_id, 0x4f57474f);
  const tables = app.db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all();
  assert(tables.some(({ name }) => name === 'memberships'));
  for (const name of ['forum_installation', 'forum_license', 'payment_plans', 'payment_orders', 'user_avatars'])
    assert(tables.some(t => t.name === name));
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM payment_orders').get().n, 0);
  assert.equal(app.db.prepare('SELECT installation_id FROM forum_installation').get().installation_id,
    app.db.prepare('SELECT installation_id FROM forum_license').get().installation_id);
});

test('only administrators may grant time-limited access to eligible accounts', async (t) => {
  const { admin, user, guest } = await setup(t);
  await guest.put(entry, { days: 7 }, 401);
  await guest.del(entry, 401);
  await admin.post('admin/moderators', {
    userId: 2,
    categoryId: 1,
    permissions: ['readRestricted', 'delegate'],
  });
  await user.put(entry, { days: 7 }, 403);
  await user.del(entry, 403);
  await admin.put(memberships + '1', { days: 7 }, 403);
  await admin.put(memberships + '999', { days: 7 }, 404);
  for (const days of [-1, 0, 0.5, 3651, '3', {}]) await admin.put(entry, { days }, 400);
  assert.equal((await user.get('state')).user.membership, null);
  await admin.put(entry, { days: 1 });
  await admin.patch('users/2', { banned: true });
  await admin.put(entry, { days: 7 }, 403);
  assert.equal((await admin.del(entry)).membership, null);
  await admin.patch('users/2', { banned: false });
  assert.equal((await user.post('login', member)).user.membership, null);
});

test('a grant extends from its current end, survives restart and keeps expiry private', async (t) => {
  const { app, admin, user, guest } = await setup(t);
  const writer = await newWriter(app);
  await writer.post('topics', { ...draft, body: 'Members see the archive.' });
  await admin.patch('topics/1', { membersOnly: true });
  const now = Date.now();
  const first = (await admin.put(entry, {})).membership;
  const expiry = Date.parse(first.expiresAt);
  assert(expiry >= now + 30 * day && expiry <= Date.now() + 30 * day);
  const extended = (await admin.put(entry, { days: 7 })).membership;
  assert.equal(Date.parse(extended.expiresAt), expiry + 7 * day);
  await app.restart();
  assert.deepEqual((await user.get('state')).user.membership, extended);
  assert.deepEqual((await admin.get('users?q=learner')).users[0].membership, extended);
  assert.equal((await user.get('topics?q=archive')).total, 1);
  const { reply } = await user.post('topics/1/replies', { body: 'Member reply' });
  const badge = { name: extended.name, color: extended.color };
  assert.deepEqual(reply.author.membership, badge);
  await user.post('topics', draft);
  assert.deepEqual((await guest.get('topics/2')).topic.author.membership, badge);
  assert.deepEqual((await guest.get('profiles/2')).profile.membership, badge);
  await writer.post('profiles/2/follow');
  assert.deepEqual((await guest.get('profiles/3/following')).users[0].membership, badge);

  assert.equal((await admin.del(entry)).membership, null);
  assert.equal((await user.get('state')).user.membership, null);
  assert.equal((await guest.get('topics/2')).topic.author.membership, null);
  assert.equal((await user.get('topics/1')).topic.body, '');
  assert.equal((await user.get('topics?q=archive')).total, 0);
  await user.patch('replies/1', { body: 'Update' }, 403);
  assert.equal((await writer.get('topics/1')).replies[0].body, 'Member reply');
});

test('expiry removes access and a fresh grant counts forward from today', async (t) => {
  const { app, admin, user } = await setup(t);
  await (await newWriter(app)).post('topics', draft);
  await admin.patch('topics/1', { membersOnly: true });
  await admin.put(entry, { days: 7 });
  assert.equal((await user.get('topics/1')).topic.restricted, false);
  app.db.prepare('UPDATE memberships SET expires_at=? WHERE user_id=2').run('2000-01-01T00:00:00.000Z');
  assert.equal((await user.get('state')).user.membership, null);
  assert.equal((await user.get('topics/1')).topic.restricted, true);
  assert.equal((await admin.get('admin/overview')).stats.members, 0);
  const now = Date.now();
  const renewed = (await admin.put(entry, { days: 1 })).membership;
  assert(Date.parse(renewed.expiresAt) >= now + day);
  assert.equal((await user.get('topics/1')).topic.restricted, false);
});
