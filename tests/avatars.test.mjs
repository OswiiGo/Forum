import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { seedAvatar } from '../src/avatarSeed.js';
import { attachAvatars } from '../server/avatar.mjs';
import { draft, fixture, member, newWriter, owner, sampleImage as png } from './http-fixture.mjs';

const image = (bytes = png, type = 'image/png') => ({
  dataUrl: 'data:' + type + ';base64,' + bytes.toString('base64'),
});
const endpoint = 'me/avatar';
const webp = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');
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

async function setup(t, options) {
  const app = await fixture(t, options);
  const admin = app.client(),
    user = app.client(),
    guest = app.client();
  await admin.post('setup', owner);
  await user.post('register', member);
  return { app, admin, user, guest };
}

test('only the current account can set or clear its avatar and malformed images never replace it', async (t) => {
  const { app, user, admin, guest } = await setup(t);
  await guest.put(endpoint, image(), 401);
  await guest.del(endpoint, 401);
  await user.post(endpoint, image(), 404);
  await user.put(endpoint, image(), 403, { Origin: 'https://other.example.test' });
  await admin.put(endpoint, { ...image(), userId: 2 }, 400);
  await admin.put('users/2/avatar', image(), 404);
  const { avatarUrl } = await user.put(endpoint, image());
  assert.match(avatarUrl, /^\/api\/avatar\/2\/[a-f0-9]{64}$/);
  await user.put(endpoint, { ...image(), id: 1 }, 400);
  const wide = Buffer.from(webp);
  wide.writeUInt16LE(2049, 26);
  for (const input of [
    image(png, 'image/jpeg'),
    image(Buffer.from('<svg/>'), 'image/svg+xml'),
    image(png.subarray(0, 28)),
    image(wide, 'image/webp'),
    { dataUrl: 'data:image/png;base64,invalid' },
  ]) {
    assert.equal((await user.put(endpoint, input, 400)).error, 'invalid_avatar');
  }
  await user.put(endpoint, image(Buffer.alloc(524289)), 413);
  assert.equal((await user.get('state')).user.avatarUrl, avatarUrl);
  assert.equal((await admin.get('state')).user.avatarUrl, undefined);
  const head = await fetch(app.url + avatarUrl, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(Number(head.headers.get('content-length')), png.length);
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.equal((await fetch(app.url + avatarUrl.replace('/2/', '/1/'))).status, 404);
  assert.deepEqual(await user.del(endpoint), { avatarUrl: null });
  assert.equal((await fetch(app.url + avatarUrl)).status, 404);
  assert.equal((await user.get('state')).user.avatarUrl, undefined);
});

test('avatar storage strips image metadata, serves safe content headers and expires old URLs', async (t) => {
  const { app, user } = await setup(t, { FORUM_READ_WORKERS: '0' });
  // One PNG ancillary chunk takes the full upload to the inclusive image size limit.
  const text = Buffer.alloc(524288 - png.length);
  text.writeUInt32BE(text.length - 12);
  text.write('tEXtComment\x00Hidden comment', 4, 'latin1');
  text.writeUInt32BE(crc32(text.subarray(4, -4)), text.length - 4);
  const pngWithText = Buffer.concat([png.subarray(0, -12), text, png.subarray(-12)]);
  const jpegWithExif = Buffer.concat([
    jpeg.subarray(0, 2),
    Buffer.from('ffe10008457869660000', 'hex'),
    jpeg.subarray(2),
  ]);
  let previous;
  for (const [type, bytes, clean] of [
    ['image/png', pngWithText, png],
    ['image/jpeg', jpegWithExif, jpeg],
    ['image/webp', webp, webp],
  ]) {
    const { avatarUrl } = await user.put(endpoint, image(bytes, type));
    assert.equal((await user.get('state')).user.avatarUrl, avatarUrl);
    const response = await fetch(app.url + avatarUrl);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), type);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.match(response.headers.get('content-security-policy'), /sandbox/);
    const served = Buffer.from(await response.arrayBuffer());
    assert(served.equals(clean));
    if (previous) assert.equal((await fetch(app.url + previous)).status, 404);
    previous = avatarUrl;
  }
});

test('avatar URLs survive restart and appear in public, account, review and moderator responses', async (t) => {
  const { app, user, admin, guest } = await setup(t);
  const writer = await newWriter(app);
  const { avatarUrl } = await user.put(endpoint, image());
  const adminPhoto = (await admin.put(endpoint, image())).avatarUrl;
  const { topic } = await user.post('topics', draft);
  assert.equal(topic.author.avatarUrl, avatarUrl);
  await writer.post('topics', { ...draft, title: 'Test a repost' });
  await user.post('topics/2/repost');
  await user.post('topics/2/replies', { body: 'A reply' });
  await user.post('profiles/3/follow');
  await writer.post('profiles/2/follow');
  await app.restart();
  await user.post('logout');
  assert.equal((await user.post('login', member)).user.avatarUrl, avatarUrl);
  const state = await user.get('state');
  assert.equal(state.user.avatarUrl, avatarUrl);
  assert.equal(state.categories.find((c) => c.id === 2).avatarUrl, undefined);
  assert.equal((await guest.get('feed')).topics.find((t) => t.id === 2).repostedBy.avatarUrl, avatarUrl);
  assert.equal((await guest.get('topics/1')).topic.author.avatarUrl, avatarUrl);
  assert.equal((await guest.get('topics/2')).replies[0].author.avatarUrl, avatarUrl);
  assert.equal((await guest.get('profiles/2')).profile.avatarUrl, avatarUrl);
  for (const list of [
    'profiles/3/followers',
    'profiles/3/following',
    'users',
    'admin/moderators/candidates?category=1',
  ]) {
    const people = (await admin.get(list)).users;
    assert.equal(people.find((p) => p.id === 2).avatarUrl, avatarUrl);
  }
  assert.equal(
    (await admin.get('admin/overview')).recent.find((t) => t.id === 1).author.avatarUrl,
    avatarUrl,
  );
  const { grant } = await admin.post('admin/moderators', { userId: 2, categoryId: 1, permissions: ['pin'] });
  assert.equal(grant.user.avatarUrl, avatarUrl);
  assert.equal(grant.grantor.avatarUrl, adminPhoto);
  assert.equal((await admin.get('admin/moderators')).grants[0].user.avatarUrl, avatarUrl);
  await admin.put('admin/review/settings', { enabled: true, keywords: ['trigger'] });
  await user.post('topics', { ...draft, body: 'trigger' });
  assert.equal((await admin.get('admin/review')).items[0].author.avatarUrl, avatarUrl);
  await user.del(endpoint);
  assert.equal((await guest.get('topics/1')).topic.author.avatarUrl, undefined);
  assert.equal((await admin.get('state')).user.avatarUrl, adminPhoto);
});

test('avatar enrichment uses one digest-only query for unique people, never for unrelated objects', () => {
  let count = 0;
  const db = {
    prepare(sql) {
      count++;
      assert.match(sql, /^SELECT user_id,digest FROM user_avatars WHERE user_id IN/);
      return {
        all(...ids) {
          assert.deepEqual(ids, [2, 3]);
          return [{ user_id: 2, digest: 'a'.repeat(64) }];
        },
      };
    },
  };
  const entity = (id = 2) => ({ id, name: 'Example' });
  const result = {
    user: entity(),
    categories: [entity()],
    topics: [{ ...entity(), author: entity(), repostedBy: entity(3) }],
    items: [{ author: entity() }],
    replies: Array.from({ length: 50 }, () => ({ author: entity() })),
  };
  attachAvatars(db, result);
  assert.equal(count, 1);
  assert(
    result.replies.every(({ author }) => author.avatarUrl && author.avatarUrl === result.user.avatarUrl),
  );
  assert.equal(result.categories[0].avatarUrl, undefined);
  assert.equal(result.topics[0].avatarUrl, undefined);
  assert.equal(result.topics[0].repostedBy.avatarUrl, undefined);
  attachAvatars(db, { categories: [entity()] });
  assert.equal(count, 1);
});

test('default avatars are same-origin PNG URLs keyed by the public numeric ID', () => {
  assert.equal(seedAvatar(2), '/avatars/dice-thumb/2.png');
  assert.equal(seedAvatar('2'), seedAvatar(2));
  assert.equal(seedAvatar('002'), '/avatars/dice-thumb/002.png');
  const longest = '9'.repeat(128);
  assert.equal(seedAvatar(longest), `/avatars/dice-thumb/${longest}.png`);
  for (const invalid of [undefined, null, '', 'unknown', -1, 1.5, ' 2', '2?extra', '../2', longest + '1']) {
    assert.equal(seedAvatar(invalid), '/avatars/dice-thumb/0.png');
  }
});
