import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { crc32 } from 'node:zlib';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture, owner, member, draft, newWriter, sampleImage, uploadFile } from './http-fixture.mjs';
import { initialize, installed, openDatabase } from '../server/db.mjs';

const privateTopic = { title: 'Club discussion', body: 'Restricted 01234', categoryId: 1 };

async function restrictedPost(admin, writer) {
  const { topic } = await writer.post('topics', privateTopic);
  await admin.patch('topics/' + topic.id, { membersOnly: true });
}

function temporary(t) {
  const path = mkdtempSync(join(tmpdir(), 'oswiigo-forum-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test('failed initialization rolls back DDL and user_version; only the first installer wins', async (t) => {
  const path = temporary(t);
  const db = openDatabase(path);
  try {
    assert.throws(
      () => initialize(db, { ...owner, description: '', registrationOpen: true }, owner, null),
      /NOT NULL/,
    );
    assert.equal(installed(db), false);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='site'").get(), undefined);
  } finally {
    db.close();
  }
  const app = await fixture(t);
  const a = app.client(),
    b = app.client();
  const results = await Promise.all(
    [owner, { ...owner, username: 'Other' }].map(
      async (values) =>
        (
          await fetch(app.url + '/api/setup', {
            method: 'POST',
            headers: { Origin: app.url, 'Content-Type': 'application/json' },
            body: JSON.stringify(values),
          })
        ).status,
    ),
  );
  assert.deepEqual(results.sort(), [200, 409]);
  assert.equal((await a.get('state')).stats.users, 1);
  assert.equal((await b.post('setup', owner, 409)).error, 'already_installed');
});

test('bootstrap token is secret, mandatory off loopback, persisted and retired. Data and sessions survive restart', async (t) => {
  const app = await fixture(t, { PUBLIC_ORIGIN: 'https://forum.example.test' });
  const a = app.client();
  const file = join(app.dir, 'setup-token');
  const token = readFileSync(file, 'utf8').trim();
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  const old = await a.get('state');
  assert.equal(old.requiresToken, true);
  assert.equal(old.installed, false);
  assert(!JSON.stringify(old).includes(token));
  assert.equal((await a.get('topics', 409)).error, 'not_installed');
  assert.equal((await a.post('setup', owner, 403)).error, 'invalid_token');
  assert.equal(
    (await a.post('setup', { ...owner, token }, 403, { Origin: 'https://else.example.test' })).error,
    'invalid_origin',
  );
  assert.equal((await a.post('setup', { ...owner, token, password: 'x' }, 400)).field, 'password');
  await app.restart();
  assert.equal(readFileSync(file, 'utf8').trim(), token);
  const result = await a.post('setup', { ...owner, token });
  assert.equal(result.user.role, 'admin');
  assert.equal(result.site.theme, 'plum');
  assert.equal(result.categories.length, 4);
  assert(!existsSync(file));
  const account = app.db.prepare('SELECT password_hash FROM users').get();
  assert(!account.password_hash.includes(owner.password));
  assert(!a.cookie.includes(app.db.prepare('SELECT digest FROM sessions').get().digest));
  const writer = await newWriter(app);
  await writer.post('topics', draft);
  await app.restart();
  assert.equal((await a.get('state')).user.name, owner.username);
  assert.equal((await a.get('topics/1')).topic.body, draft.body);
  assert.equal((await a.post('logout')).user, null);
  assert.equal((await a.get('state')).user, null);
  assert.equal(
    (await a.post('login', { ...owner, password: randomUUID() }, 401)).error,
    'invalid_credentials',
  );
  assert.equal((await a.post('login', owner)).user.id, 1);
});

test('account isolation, admin controls, registration and suspension', async (t) => {
  const app = await fixture(t);
  const admin = app.client(),
    user = app.client(),
    guest = app.client();
  await admin.post('setup', owner);
  assert.equal((await guest.get('users', 401)).error, 'unauthorized');
  await guest.post('topics', draft, 401);
  await guest.get('topics?sort=saved', 401);
  const account = (await user.post('register', { ...member, role: 'admin' })).user;
  assert.equal(account.role, 'member');
  await guest.post('register', { ...member, username: 'LEARNER', email: 'other@example.test' }, 409);
  await guest.post('register', { ...member, username: 'Other', email: member.email.toUpperCase() }, 409);
  await user.get('users', 403);
  await user.patch('settings', { theme: 'ink' }, 403);
  await user.post('categories', { name: 'More' }, 403);
  await user.patch('users/1', { banned: true }, 403);
  await admin.patch('users/1', { banned: true }, 403);
  const filtered = await admin.get('users?q=learner');
  assert.equal(filtered.total, 1);
  assert.equal(filtered.users[0].email, member.email);
  assert.equal(filtered.users[0].membership, null);
  assert(!Object.hasOwn(filtered.users[0], 'password_hash'));
  await admin.patch('users/2', { banned: true });
  assert.equal((await user.get('state')).user, null);
  await user.post('topics', draft, 401);
  assert.equal((await user.post('login', member, 403)).error, 'banned');
  await admin.patch('users/2', { banned: false });
  assert.equal((await user.get('state')).user, null);
  assert.equal((await user.post('login', member)).user.id, 2);
  await admin.patch('settings', { theme: 'unknown' }, 400);
  const changed = await admin.patch('settings', {
    registrationOpen: false,
    theme: 'midnight',
    language: 'en',
  });
  assert.equal(changed.site.theme, 'midnight');
  assert.equal((await guest.post('register', {}, 403)).error, 'registration_closed');
});

test('topics, scoped search, moderation, reactions, cascading deletion and category constraints', async (t) => {
  const app = await fixture(t);
  const admin = app.client(),
    user = app.client(),
    other = app.client();
  await admin.post('setup', owner);
  await user.post('register', member);
  await other.post('register', { ...member, username: 'riley', email: 'riley@example.test' });
  await admin.post('categories', { name: 'Events', color: 'red' }, 400);
  await admin.post('categories', { name: 'Events', color: '#112233' });
  await admin.post('categories', { name: 'EVENTS' }, 409);
  assert.equal((await admin.patch('categories/5', { name: 'Meetups' })).categories.at(-1).color, '#112233');
  await user.post('topics', { ...draft, categoryId: 42 }, 400);
  await user.post('topics', { ...draft, body: ' ' }, 400);
  await user.post('topics', { ...draft, categoryId: 5 });
  assert.equal((await admin.del('categories/5', 409)).error, 'category_not_empty');
  await other.patch('topics/1', { body: 'Oops' }, 403);
  await other.del('topics/1', 403);
  await user.patch('topics/1', { pinned: true }, 403);
  await user.patch('topics/1', { body: 'Meeting tomorrow' });
  await other.post('topics', { ...draft, title: 'Another' });
  assert.equal((await user.get('topics?sort=mine')).total, 1);
  assert.equal((await admin.get('topics?sort=newest')).topics[0].id, 2);
  assert.equal((await user.get('topics?q=ToMorrow&category=5')).total, 1);
  assert.equal((await user.get('topics?q=%25')).total, 0);
  assert.equal((await other.post('topics/1/like')).topic.likeCount, 1);
  assert.equal((await user.get('topics?sort=popular')).topics[0].id, 1);
  assert.equal((await user.get('topics/1')).topic.liked, false);
  assert.equal((await other.post('topics/1/like')).topic.likeCount, 0);
  assert.equal((await other.post('topics/1/save')).topic.saved, true);
  assert.equal((await user.get('topics?sort=saved')).total, 0);
  assert.equal((await other.get('topics?sort=saved')).total, 1);
  const reply = (await other.post('topics/1/replies', { body: 'See you!' })).reply;
  assert.equal(reply.author.name, 'riley');
  await user.del('replies/1', 403);
  assert.equal((await other.patch('replies/1', { body: 'See you soon' })).reply.body, 'See you soon');
  assert.equal((await user.get('topics/1')).replies.length, 1);
  assert.equal((await user.get('topics?sort=unanswered')).total, 1);
  await admin.patch('topics/1', { pinned: true, locked: true });
  assert.equal((await user.get('topics?sort=newest')).topics[0].id, 1);
  assert.equal((await user.post('topics/1/replies', { body: 'Nope' }, 403)).error, 'locked');
  await other.patch('replies/1', { body: 'Cannot edit while locked' }, 403);
  await user.patch('topics/1', { title: 'Cannot edit while locked' }, 403);
  await other.del('replies/1');
  await admin.patch('topics/1', { locked: false });
  await other.post('topics/1/replies', { body: 'Restored' });
  await user.del('topics/1');
  await other.get('topics/1', 404);
  assert.equal((await other.get('topics?sort=saved')).total, 0);
  assert.equal((await user.get('state')).stats.replies, 0);
  for (const id of [5, 4, 3, 2]) await admin.del('categories/' + id);
  await admin.del('topics/2');
  assert.equal((await admin.del('categories/1', 409)).error, 'last_category');
  assert.deepEqual(app.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('members-only content is withheld on detail, listing and search for ineligible users', async (t) => {
  const app = await fixture(t);
  const admin = app.client(),
    user = app.client(),
    guest = app.client();
  await admin.post('setup', owner);
  await user.post('register', member);
  await user.post('topics', { ...privateTopic, membersOnly: true }, 403);
  const writer = await newWriter(app);
  await restrictedPost(admin, writer);
  await writer.post('topics/1/replies', { body: 'Private answer' });
  assert.equal((await admin.get('topics/1')).topic.restricted, false);
  for (const client of [guest, user]) {
    const listing = await client.get('topics?q=club');
    assert.equal(listing.total, 1);
    assert.equal(listing.topics[0].body, '');
    assert.equal((await client.get('topics?q=01234')).total, 0);
    const { topic, replies } = await client.get('topics/1');
    assert.equal(topic.restricted, true);
    assert.equal(topic.body, '');
    assert.deepEqual(replies, []);
  }
  await user.post('topics/1/save');
  await user.post('topics/1/like', {}, 403);
  await user.post('topics/1/replies', { body: 'Try' }, 403);
  await admin.patch('topics/1', { membersOnly: false });
  assert.equal((await user.get('topics/1')).replies[0].body, 'Private answer');
  await user.post('topics', draft);
  await admin.patch('topics/2', { membersOnly: true });
  assert.equal((await user.get('topics/2')).topic.restricted, false);
  await user.patch('topics/2', { membersOnly: false }, 403);
});

test('SPA fallback, protected data, validation, request limits, expired sessions and pagination', async (t) => {
  const app = await fixture(t);
  mkdirSync(join(app.dist, 'assets'), { recursive: true });
  writeFileSync(join(app.dist, 'index.html'), '<html>Forum</html>');
  writeFileSync(join(app.dist, 'assets', 'app-ABCD1234.js'), 'export {}');
  for (const path of [
    '/topics/12',
    '/console',
    '/console/appearance',
    '/console/discussions?filter=locked',
  ]) {
    const index = await fetch(app.url + path);
    assert.equal(await index.text(), '<html>Forum</html>');
    assert.match(index.headers.get('cache-control'), /no-transform/);
    assert.match(index.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  }
  assert.match((await fetch(app.url + '/assets/app-ABCD1234.js')).headers.get('cache-control'), /immutable/);
  assert.equal((await fetch(app.url + '/assets/missing.js')).status, 404);
  assert.equal((await fetch(app.url + '/data/forum.sqlite')).status, 404);
  if (process.platform !== 'win32') {
    symlinkSync(join(app.dir, 'forum.sqlite'), join(app.dist, 'exposed.js'));
    assert.equal((await fetch(app.url + '/exposed.js')).status, 404);
  }
  const admin = app.client();
  assert.equal((await admin.get('health')).installed, false);
  await admin.post('setup', owner);
  await admin.get('topics?sort=random', 400);
  await admin.get('topics?page=-1', 400);
  const writer = await newWriter(app);
  await writer.post('topics', draft, 403, { 'Sec-Fetch-Site': 'cross-site' });
  await writer.post('topics', draft, 415, { 'Content-Type': 'text/plain' });
  await writer.post('topics', [], 400);
  await writer.post('topics', { body: 'x'.repeat(140000) }, 413);
  for (let i = 0; i < 21; i++) await writer.post('topics', { ...draft, title: 'Topic ' + i });
  assert.equal((await admin.get('topics')).topics.length, 20);
  assert.equal((await admin.get('topics?page=2')).topics.length, 1);
  for (let i = 0; i < 51; i++) await writer.post('topics/1/replies', { body: 'Reply ' + i });
  assert.equal((await admin.get('topics/1')).replies.length, 50);
  const secondPage = await admin.get('topics/1?page=2');
  assert.equal(secondPage.total, 51);
  assert.equal(secondPage.replies[0].body, 'Reply 50');
  app.db.exec('UPDATE sessions SET expires_at=0');
  assert.equal((await admin.get('state')).user, null);
  for (let i = 0; i < 15; i++) await admin.post('login', {}, 400);
  assert.equal((await admin.post('login', {}, 429)).error, 'rate_limited');
});

test('only the previous default site name gets the current spelling on read', async (t) => {
  const app = await fixture(t);
  const admin = app.client();
  await admin.post('setup', owner);
  for (const [stored, expected] of [
    ['OsWiiGo Forum', 'OswiiGo Forum'],
    ['OsWiiGo Forum Club', 'OsWiiGo Forum Club'],
  ]) {
    app.db.prepare('UPDATE site SET name=? WHERE id=1').run(stored);
    assert.equal((await admin.get('state')).site.name, expected);
    assert.equal(app.db.prepare('SELECT name FROM site WHERE id=1').get().name, stored);
  }
});

test('registration policy survives changes between open, invite-only and closed modes', async (t) => {
  const app = await fixture(t);
  const admin = app.client();
  const defaultSite = await admin.post('setup', { ...owner, name: undefined });
  assert.equal(defaultSite.site.name, 'OswiiGo Forum');
  assert.equal(defaultSite.site.logoUrl, null);
  assert.equal(defaultSite.site.registrationMode, 'open');
  await admin.patch('settings', { registrationMode: 'unexpected' }, 400);
  await admin.patch('settings', { registrationMode: 'invite' });
  assert.equal(
    (await admin.patch('settings', { registrationOpen: true, description: 'Legacy' })).site.registrationMode,
    'invite',
  );
  assert.equal((await admin.patch('settings', { registrationOpen: false })).site.registrationMode, 'closed');
  const { code } = await admin.post('invites', {});
  assert.equal(
    (await app.client().post('register', { ...member, inviteCode: code }, 403)).error,
    'registration_closed',
  );
  assert.equal((await admin.patch('settings', { registrationOpen: true })).site.registrationMode, 'open');
  await app.client().post('register', { ...member, inviteCode: code });
  assert.equal((await admin.get('invites')).invites[0].status, 'active');

  for (const mode of ['closed', 'invite', 'open']) {
    await admin.patch('settings', { registrationMode: mode });
    await app.restart();
    const { site, stats } = await admin.get('state');
    assert.equal(site.registrationMode, mode);
    assert.equal(stats.users, 2);
  }
});

test('invite-only registration consumes exactly one code under concurrent requests, with no code disclosure', async (t) => {
  const app = await fixture(t);
  const admin = app.client(),
    a = app.client(),
    b = app.client();
  const start = await admin.post('setup', { ...owner, registrationMode: 'invite' });
  assert.equal(start.site.registrationOpen, true);
  await a.get('invites', 401);
  await a.post('invites', {}, 401);
  assert.equal((await a.post('register', member, 403)).error, 'invite_required');
  assert.equal((await a.post('register', { ...member, inviteCode: 'invalid' }, 403)).error, 'invalid_invite');
  for (const expiresInDays of [0, 1.5, 366]) await admin.post('invites', { expiresInDays }, 400);
  const { invite, code } = await admin.post('invites', { expiresInDays: 3 });
  assert.match(code, /^[\w-]{32}$/);
  assert.equal(Date.parse(invite.expiresAt) - Date.parse(invite.createdAt), 3 * 86400000);
  const sqlRow = app.db.prepare('SELECT * FROM invites WHERE id=?').get(invite.id);
  assert.match(sqlRow.digest, /^[0-9a-f]{64}$/);
  assert(!JSON.stringify(sqlRow).includes(code));
  assert(!JSON.stringify(await admin.get('invites')).includes(sqlRow.digest));
  assert(!JSON.stringify(await admin.get('invites')).includes(code));
  await app.restart();
  await a.post('register', { ...member, password: 'short', inviteCode: code }, 400);
  await a.post('register', { ...member, email: owner.email, inviteCode: code }, 409);
  assert.equal((await admin.get('invites')).invites[0].status, 'active');

  const attempts = await Promise.all(
    ['First', 'Second'].map(async (username) => {
      const res = await fetch(app.url + '/api/register', {
        method: 'POST',
        headers: { Origin: app.url, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username,
          email: username + '@example.test',
          password: member.password,
          inviteCode: code,
        }),
      });
      return { status: res.status, data: await res.json() };
    }),
  );
  assert.deepEqual(attempts.map((x) => x.status).sort(), [200, 403]);
  const account = attempts.find((x) => x.status === 200).data.user;
  assert.equal(attempts.find((x) => x.status === 403).data.error, 'invalid_invite');
  assert.equal((await admin.get('state')).stats.users, 2);
  assert.equal(app.db.prepare('SELECT used_by FROM invites WHERE id=?').get(invite.id).used_by, account.id);
  const used = (await admin.get('invites')).invites[0];
  assert.equal(used.status, 'used');
  assert(used.usedAt);
  assert.equal((await admin.del('invites/' + invite.id, 409)).error, 'invite_unavailable');
  await a.post('register', { ...member, inviteCode: code }, 403);
  await b.post('login', { email: account.name + '@example.test', password: member.password });
  await b.get('invites', 403);
  await b.post('invites', {}, 403);
  await b.del('invites/' + invite.id, 403);
  const revoked = await admin.post('invites');
  await admin.del('invites/' + revoked.invite.id);
  await a.post('register', { ...member, inviteCode: revoked.code }, 403);
  const expired = await admin.post('invites');
  app.db
    .prepare('UPDATE invites SET expires_at=? WHERE id=?')
    .run(new Date(Date.now() - 10).toISOString(), expired.invite.id);
  await a.post('register', { ...member, inviteCode: expired.code }, 403);
  assert.deepEqual(
    (await admin.get('invites')).invites.map((r) => r.status),
    ['expired', 'revoked', 'used'],
  );
});

test('logo upload accepts three raster formats, isolates data, enforces dimensions and invalidates old URLs', async (t) => {
  const app = await fixture(t);
  const admin = app.client(),
    user = app.client(),
    guest = app.client();
  await admin.post('setup', owner);
  await user.post('register', member);
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const webp = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');
  // Minimal single-scan grayscale JPEG fixture.
  const jpeg = Buffer.from(
    'ffd8ffdb004300' +
      '01'.repeat(64) +
      'ffc0000b080001000101011100ffc40026' +
      '0001' +
      '00'.repeat(16) +
      '1001' +
      '00'.repeat(16) +
      'ffda0008010100003f003fffd9',
    'hex',
  );
  const data = (mime, bytes) => ({ dataUrl: 'data:' + mime + ';base64,' + bytes.toString('base64') });
  await guest.put('logo', data('image/png', png), 401);
  await user.put('logo', data('image/png', png), 403);
  await admin.put('logo', data('image/png', png), 403, { Origin: 'https://other.example.test' });
  let previous;
  for (const [mime, bytes] of [
    ['image/png', png],
    ['image/jpeg', jpeg],
    ['image/webp', webp],
  ]) {
    const { site } = await admin.put('logo', data(mime, bytes));
    assert.match(site.logoUrl, /^\/api\/logo\/[0-9a-f]{64}$/);
    assert.equal((await guest.get('state')).site.logoUrl, site.logoUrl);
    const res = await fetch(app.url + site.logoUrl);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), mime);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.match(res.headers.get('content-security-policy'), /sandbox/);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes);
    if (previous) assert.equal((await fetch(app.url + previous)).status, 404);
    previous = site.logoUrl;
  }
  await app.restart();
  assert.equal((await guest.get('state')).site.logoUrl, previous);
  const hugeJpeg = Buffer.from(jpeg);
  hugeJpeg.writeUInt16BE(2049, hugeJpeg.indexOf(Buffer.from('ffc0', 'hex')) + 7);
  const wideWebp = Buffer.from(webp);
  wideWebp.writeUInt16LE(2049, 26);
  for (const input of [
    data('image/png', jpeg),
    data('image/svg+xml', Buffer.from('<svg/>')),
    data('image/png', png.subarray(0, 32)),
    data('image/jpeg', hugeJpeg),
    data('image/webp', wideWebp),
    { dataUrl: 'data:image/png;base64,not real' },
  ]) {
    assert.equal((await admin.put('logo', input, 400)).error, 'invalid_logo');
  }
  await admin.put('logo', data('image/png', Buffer.alloc(524289)), 413);
  assert.deepEqual(Buffer.from(await (await fetch(app.url + previous)).arrayBuffer()), webp);
  await user.del('logo', 403);
  assert.equal((await admin.del('logo')).site.logoUrl, null);
  assert.equal((await fetch(app.url + previous)).status, 404);
});

test('logo endpoint accepts exactly 512 KiB without increasing the general API request limit', async (t) => {
  const app = await fixture(t);
  const admin = app.client();
  await admin.post('setup', owner);
  const pixel = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const comment = Buffer.alloc(512 * 1024 - pixel.length, 0x41);
  comment.writeUInt32BE(comment.length - 12, 0);
  comment.write('tEXtComment\0', 4, 'latin1');
  comment.writeUInt32BE(crc32(comment.subarray(4, -4)), comment.length - 4);
  const data = Buffer.concat([pixel.subarray(0, 33), comment, pixel.subarray(33)]);
  const dataUrl = 'data:image/png;base64,' + data.toString('base64');
  const { site } = await admin.put('logo', { dataUrl });
  assert.equal((await fetch(app.url + site.logoUrl)).headers.get('content-length'), '524288');
  await admin.patch('settings', { dataUrl }, 413);
});

test('admins can find and revoke older invitations outside the first page', async (t) => {
  const app = await fixture(t);
  const admin = app.client();
  await admin.post('setup', owner);
  const { invite } = await admin.post('invites');
  const add = app.db.prepare('INSERT INTO invites(digest,created_at,expires_at) VALUES(?,?,?)');
  for (let i = 0; i < 100; i++) add.run(randomUUID(), invite.createdAt, invite.expiresAt);
  const first = await admin.get('invites');
  assert.equal(first.total, 101);
  assert.equal(first.pageSize, 100);
  assert.equal(first.invites.length, 100);
  assert(!first.invites.some((i) => i.id === invite.id));
  const second = await admin.get('invites?page=2');
  assert.equal(second.page, 2);
  assert.equal(second.invites[0].id, invite.id);
  await admin.del('invites/' + invite.id);
  assert.equal((await admin.get('invites?page=2')).invites[0].status, 'revoked');
  await admin.get('invites?page=0', 400);
});

test('administration dashboard uses real UTC events, activity order and eligible unique memberships', async (t) => {
  const app = await fixture(t);
  const admin = app.client(),
    user = app.client(),
    guest = app.client();
  await admin.post('setup', owner);
  const initial = await admin.get('admin/overview');
  assert.deepEqual(initial.stats, { users: 1, topics: 0, replies: 0, members: 0 });
  assert.deepEqual(initial.recent, []);
  assert.equal(initial.categories.length, 4);
  assert(initial.categories.every((c) => c.topics === 0));
  await user.post('register', member);
  for (const path of ['admin/overview', 'admin/topics']) {
    await guest.get(path, 401);
    await user.get(path, 403);
    await admin.post(path, {}, 404);
  }
  await restrictedPost(admin, user);
  await admin.patch('topics/1', { pinned: true });
  await user.post('topics', draft);
  await user.post('topics/2/replies', { body: 'Reply' });
  const today = new Date().toISOString().slice(0, 10);
  const day = (n) => new Date(Date.parse(today) - n * 86400000).toISOString();
  app.db.prepare('UPDATE topics SET created_at=? WHERE id=1').run(day(14));
  app.db.prepare('UPDATE topics SET created_at=? WHERE id=2').run(day(13));
  app.db.prepare('UPDATE replies SET created_at=? WHERE id=1').run(day(2));
  await admin.put('admin/memberships/2', { days: 7 });
  await admin.put('admin/memberships/2', { days: 30 });
  const stats = await admin.get('admin/overview');
  assert.deepEqual(stats.stats, { users: 2, topics: 2, replies: 1, members: 1 });
  assert.deepEqual(
    stats.recent.map((x) => x.id),
    [2, 1],
  );
  assert.equal(stats.recent[0].lastActivityAt, day(2));
  assert.equal(stats.recent[1].body, privateTopic.body);
  assert.equal(stats.categories[0].topics, 2);
  assert.equal(stats.activity.length, 14);
  for (const [i, bucket] of stats.activity.entries()) {
    assert.equal(bucket.date, day(13 - i).slice(0, 10));
    assert.equal(bucket.topics, Number(!i));
    assert.equal(bucket.replies, Number(i === 11));
  }
  assert(!JSON.stringify(stats).includes(member.email));
  app.db.prepare('UPDATE memberships SET expires_at=? WHERE user_id=2').run('2001-01-01T00:00:00.000Z');
  assert.equal((await admin.get('admin/overview')).stats.members, 0);
  await admin.del('topics/2');
  assert.equal((await admin.get('admin/overview')).stats.replies, 0);
});

test('discussion moderation combines search, category and state filters without changing public topics', async (t) => {
  const app = await fixture(t);
  const admin = app.client(),
    user = app.client();
  await admin.post('setup', owner);
  await user.post('register', member);
  await restrictedPost(admin, await newWriter(app));
  await user.post('topics', draft);
  await user.post('topics/2/replies', { body: 'First' });
  await admin.patch('topics/1', { locked: true, categoryId: 2 });
  await admin.patch('topics/2', { pinned: true });
  for (let i = 0; i < 19; i++) await user.post('topics', { ...draft, title: 'Extra ' + i });
  const list = (q) => admin.get('admin/topics?' + q);
  assert.equal((await list('filter=all')).topics.length, 20);
  assert.equal((await list('page=2')).topics.length, 1);
  assert.equal((await list('filter=unanswered')).total, 20);
  assert.equal((await list('filter=locked&category=2&q=01234')).topics[0].id, 1);
  assert.equal((await list('filter=locked&category=1')).total, 0);
  assert.equal((await list('filter=pinned')).topics[0].id, 2);
  assert.equal((await list('filter=members')).total, 1);
  assert.equal((await admin.get('admin/overview')).recent.length, 6);
  await admin.get('admin/topics?filter=unlisted', 400);
  await admin.get('admin/topics?category=0', 400);
  await user.get('admin/topics?filter=members&q=01234', 403);
  assert.equal((await user.get('topics?q=01234')).total, 0);
  await user.patch('topics/2', { locked: true }, 403);
  await admin.patch('topics/1', { locked: false });
  assert.equal((await list('filter=locked')).total, 0);
  await admin.del('topics/1');
  assert.equal((await list('filter=members')).total, 0);
});

test('attachments require ownership until publishing, then follow the topic, including range reads and replies', async (t) => {
  const app = await fixture(t);
  const admin = app.client(),
    user = app.client();
  await admin.post('setup', owner);
  await user.post('register', member);
  await uploadFile(app, null, sampleImage, 'image/png', 401);
  await uploadFile(app, user, sampleImage, 'image/svg+xml', 415);
  await uploadFile(app, user, Buffer.from('<html>not an image</html>'), 'image/jpeg', 415);
  await uploadFile(app, user, Buffer.alloc(8 * 1024 ** 2 + 1), 'image/png', 413);
  const writer = await newWriter(app);
  const image = await uploadFile(app, writer);
  const second = await uploadFile(app, writer);
  const read = async (file, status, client, options = {}) => {
    const result = await fetch(app.url + file.url, {
      method: options.method || 'GET',
      headers: {
        ...(client ? { Cookie: client.cookie } : {}),
        ...(options.range ? { Range: options.range } : {}),
      },
    });
    assert.equal(result.status, status);
    assert.match(result.headers.get('cache-control'), /no-store/);
    return result;
  };
  await read(image, 404);
  await user.post('topics', { ...draft, media: [image.id] }, 400);
  await writer.post('topics', { ...draft, media: [image.id, image.id] }, 400);
  await writer.post('topics', { ...draft, media: [image.id, randomUUID()] }, 400);
  assert.equal((await admin.get('topics')).total, 0);
  const { topic } = await writer.post('topics', { ...draft, body: '', media: [image.id, second.id] });
  assert.deepEqual(topic.media, [image, second]);
  const id = 'topics/' + topic.id;
  assert.deepEqual((await user.get('topics')).topics[0].media, [image, second]);
  const full = await read(image, 200);
  assert.equal(full.headers.get('content-type'), 'image/png');
  assert.equal(full.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), sampleImage);
  const partial = await read(image, 206, null, { range: 'bytes=0-7' });
  assert.equal(partial.headers.get('content-range'), 'bytes 0-7/' + sampleImage.length);
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), sampleImage.subarray(0, 8));
  const suffix = await read(image, 206, null, { range: 'bytes=-8' });
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), sampleImage.subarray(-8));
  await read(image, 416, null, { range: 'bytes=9999-' });
  await user.patch(id, { media: [] }, 403);
  await admin.patch(id, { media: [] }, 400);
  assert.deepEqual((await admin.patch(id, { media: [second.id, image.id] })).topic.media, [second, image]);
  await writer.post(id + '/replies', { media: [image.id] }, 400);
  const replyImage = await uploadFile(app, user);
  const { reply } = await user.post(id + '/replies', { media: [replyImage.id] });
  assert.deepEqual(reply.media, [replyImage]);
  assert.deepEqual((await user.patch('replies/' + reply.id, { body: 'More context.' })).reply.media, [
    replyImage,
  ]);
  await admin.patch(id, { membersOnly: true });
  assert.deepEqual((await user.get(id)).topic.media, []);
  await read(image, 404, user, { range: 'bytes=1-' });
  await read(replyImage, 404, user);
  await read(replyImage, 200, admin);
  const grant = await admin.post('admin/moderators', {
    userId: 2,
    categoryId: 1,
    permissions: ['readRestricted'],
  });
  await read(replyImage, 200, user);
  await admin.del('admin/moderators/' + grant.grant.id);
  await read(replyImage, 404, user);
  await app.restart();
  await read(image, 200, admin, { method: 'HEAD' });
  await admin.patch(id, { media: [second.id] });
  await read(image, 404, admin);
  await admin.del(id);
  await read(second, 404, admin);
  await read(replyImage, 404, admin);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM media').get().n, 0);
});

test('a category moderator can only exercise individually granted actions in scope', async (t) => {
  const app = await fixture(t),
    admin = app.client(),
    user = app.client();
  await admin.post('setup', owner);
  await user.post('register', member);
  const grant = (categoryId, permissions) =>
    admin.post('admin/moderators', { userId: 2, categoryId, permissions });
  const writer = await newWriter(app);
  await writer.post('topics', draft);
  await writer.post('topics', { ...draft, categoryId: 2 });
  await writer.post('topics/1/replies', { body: 'Original' });
  await grant(1, ['lock', 'move', 'editReplies']);
  await user.patch('topics/1', { locked: true, pinned: true }, 403);
  assert.equal((await user.get('topics/1')).topic.locked, false);
  await user.patch('topics/1', { locked: true });
  await user.patch('topics/1', { body: 'Edited' }, 403);
  await user.patch('topics/1', { categoryId: 2 }, 403);
  await user.patch('topics/2', { locked: true }, 403);
  await user.patch('replies/1', { body: 'Edited by moderator' });
  await user.del('replies/1', 403);
  await user.del('topics/1', 403);
  await grant(2, ['move']);
  await user.patch('topics/1', { categoryId: 2, locked: false }, 403);
  await user.patch('topics/1', { categoryId: 2 });
  await user.patch('replies/1', { body: 'No longer permitted' }, 403);
  await user.patch('topics/1', { locked: false }, 403);
  assert.equal((await user.get('topics/1')).topic.locked, true);
});
