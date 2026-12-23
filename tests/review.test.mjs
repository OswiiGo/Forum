import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { draft, fixture, member, newWriter, owner, uploadFile } from './http-fixture.mjs';

const queue = 'admin/review';
const settings = queue + '/settings';
const mine = 'topics?sort=mine';
const myReplies = 'my/reviews';
const rules = { enabled: true, keywords: ['review me', '待审核'] };
const flagged = { ...draft, body: 'Please review me before publishing.' };

async function site(t) {
  const app = await fixture(t);
  const admin = app.client();
  const user = app.client();
  await admin.post('setup', owner);
  await user.post('register', member);
  return { app, admin, user, guest: app.client() };
}

async function singleReview(admin) {
  const result = await admin.get(queue);
  assert.equal(result.total, 1);
  assert.equal(result.items.length, 1);
  return result.items[0];
}

function decide(client, { kind, id, reviewId }, decision, status) {
  return client.post(queue + '/' + kind + '/' + id, { decision, reviewId }, status);
}

async function readFile(app, file, client, status) {
  const response = await fetch(app.url + file.url, {
    headers: { Range: 'bytes=0-7', ...(client?.cookie ? { Cookie: client.cookie } : {}) },
  });
  assert.equal(response.status, status);
  assert.match(response.headers.get('cache-control'), /no-store/);
  if (status === 206) assert.equal((await response.arrayBuffer()).byteLength, 8);
  else await response.body.cancel();
}

test('administrators can manage and remove discussions but cannot author topics or replies', async (t) => {
  const { admin, user, guest } = await site(t);
  await admin.post('topics', draft, 403);
  await admin.post('topics', { ...draft, membersOnly: true }, 403);
  await user.post('topics', draft);
  await admin.post('topics/1/replies', { body: 'No administrative authorship' }, 403);
  await user.post('topics/1/replies', { body: 'Ordinary reply' });
  await admin.patch('topics/1', { pinned: true, locked: true });
  await admin.del('replies/1');
  assert.equal((await guest.get('topics/1')).topic.replyCount, 0);
  await admin.del('topics/1');
  assert.equal((await guest.get('topics')).total, 0);

  // A lock prevents new contributions, not the author's right to delete a topic.
  const { topic } = await user.post('topics', draft);
  await admin.patch('topics/' + topic.id, { locked: true });
  await user.del('topics/' + topic.id);
  await guest.get('topics/' + topic.id, 404);
});

test('review starts disabled and enabling it leaves previously published discussions and media visible', async (t) => {
  const { app, admin, user, guest } = await site(t);
  const file = await uploadFile(app, user);
  await user.post('topics', { ...flagged, media: [file.id] });
  await user.post('topics/1/replies', { body: flagged.body });
  await app.restart();
  assert.deepEqual(await admin.get(settings), { enabled: false, keywords: [] });
  await admin.put(settings, rules);
  assert.equal((await admin.get(queue)).total, 0);
  const existing = await guest.get('topics/1');
  assert.equal(existing.topic.reviewStatus, 'published');
  assert.equal(existing.replies[0].reviewStatus, 'published');
  await readFile(app, file, guest, 206);
  assert.deepEqual(app.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('review settings and decisions stay private to administrators, including against delegated moderators', async (t) => {
  const { app, admin, user, guest } = await site(t);
  await admin.post('admin/moderators', {
    userId: 2,
    categoryId: 1,
    permissions: ['readRestricted', 'edit', 'delete', 'delegate'],
  });
  for (const [client, status] of [
    [guest, 401],
    [user, 403],
  ]) {
    await client.get(settings, status);
    await client.put(settings, rules, status);
    await client.get(queue, status);
  }
  await guest.get(myReplies, 401);
  for (const invalid of [
    { ...rules, enabled: 1 },
    { ...rules, keywords: 'string' },
    { ...rules, keywords: [] },
    { ...rules, keywords: ['   '] },
    { ...rules, keywords: ['x'.repeat(81)] },
    { ...rules, keywords: Array.from({ length: 201 }, (_, i) => String(i)) },
  ])
    await admin.put(settings, invalid, 400);
  const normalized = await admin.put(settings, {
    enabled: true,
    keywords: [' review me ', 'REVIEW ME', '待审核'],
  });
  assert.deepEqual(normalized, rules);
  await app.restart();
  assert.deepEqual(await admin.get(settings), rules);
  assert(!JSON.stringify(await user.get('state')).includes('待审核'));
  await user.post('topics', { ...draft, title: 'RE\u200bVIEW  ME', body: '附件待审核内容' });
  const pending = await singleReview(admin);
  assert.deepEqual(pending.matchedKeywords, rules.keywords);
  await decide(user, pending, 'approve', 403);
  await decide(guest, pending, 'reject', 401);
  await decide(admin, pending, 'unknown', 400);
  await admin.post(queue + '/topic/1', { decision: 'approve' }, 400);
  await admin.put(settings, { enabled: false, keywords: ['different'] });
  assert.deepEqual(await singleReview(admin), pending);
  assert.equal(
    (await user.post('topics', { ...draft, title: 'Something different' })).topic.reviewStatus,
    'published',
  );
  assert.equal((await guest.get('topics')).total, 1);
  await guest.get('topics/1', 404);
});

test('pending topics stay off listings, reactions, search and media until approved, including after edits', async (t) => {
  const { app, admin, user, guest } = await site(t);
  const other = await newWriter(app);
  await admin.put(settings, rules);
  const image = await uploadFile(app, user);
  await user.post('topics', { ...flagged, media: [image.id, randomUUID()] }, 400);
  assert.equal((await admin.get(queue)).total, 0);
  const { topic } = await user.post('topics', {
    ...draft,
    title: '待审核 title',
    media: [image.id],
    reviewStatus: 'published',
  });
  const path = 'topics/' + topic.id;
  assert.equal(topic.reviewStatus, 'pending');
  assert.equal((await user.get(mine)).topics[0].reviewStatus, 'pending');
  assert.equal((await user.get(path)).topic.body, draft.body);
  for (const viewer of [other, guest]) {
    await viewer.get(path, 404);
    assert.equal((await viewer.get('topics?q=title')).total, 0);
    const state = await viewer.get('state');
    assert.equal(state.stats.topics, 0);
    assert.equal(state.categories[0].topicCount, 0);
    await readFile(app, image, viewer, 404);
  }
  await readFile(app, image, admin, 206);
  await readFile(app, image, user, 206);
  for (const action of ['/save', '/like', '/replies']) await other.post(path + action, { body: 'Test' }, 404);
  const first = await singleReview(admin);
  assert.equal(first.id, topic.id);
  assert.equal(first.kind, 'topic');
  assert.equal(first.author.id, topic.author.id);
  assert.deepEqual(first.matchedKeywords, ['待审核']);
  assert.deepEqual(first.media, [image]);
  await decide(admin, first, 'approve');
  assert.equal((await admin.get(queue)).total, 0);
  assert.equal((await guest.get(path)).topic.reviewStatus, 'published');
  await readFile(app, image, guest, 206);
  await other.post(path + '/save');
  assert.equal((await other.get('topics?sort=saved')).total, 1);
  const replyImage = await uploadFile(app, other);
  const { reply } = await other.post(path + '/replies', { body: 'Visible', media: [replyImage.id] });
  await readFile(app, replyImage, guest, 206);
  const edited = await user.patch(path, { title: draft.title, body: 'REVIEW\nME please' });
  assert.equal(edited.topic.reviewStatus, 'pending');
  await guest.get(path, 404);
  await readFile(app, image, guest, 404);
  await readFile(app, replyImage, guest, 404);
  await readFile(app, replyImage, user, 404);
  await other.patch('replies/' + reply.id, { body: 'Changed' }, 404);
  assert.deepEqual((await user.get(path)).replies, []);
  assert.equal((await admin.get('admin/overview')).stats.replies, 0);
  assert.equal((await other.get('topics?sort=saved')).total, 0);
  const second = await singleReview(admin);
  assert.notEqual(second.reviewId, first.reviewId);
  assert.deepEqual(second.matchedKeywords, ['review me']);
  assert.equal((await decide(admin, first, 'approve', 409)).error, 'review_closed');
  assert.deepEqual(await singleReview(admin), second);
  await decide(admin, second, 'approve');
  assert.equal((await other.get('topics?sort=saved')).total, 1);
  assert.equal((await guest.get(path)).topic.body, edited.topic.body);
  assert.equal((await guest.get(path)).replies[0].body, reply.body);
  await readFile(app, replyImage, guest, 206);
  await decide(admin, second, 'reject', 409);
  assert.equal((await user.get(mine)).topics[0].reviewStatus, 'published');
});

test('withdrawing a pending topic ends the review atomically and stale decisions cannot revive it', async (t) => {
  const { app, admin, user, guest } = await site(t);
  const other = await newWriter(app);
  await admin.put(settings, rules);
  const photo = await uploadFile(app, user);
  const { topic } = await user.post('topics', { ...flagged, media: [photo.id] });
  const path = 'topics/' + topic.id;
  const pending = await singleReview(admin);
  await other.del(path, 404);
  await user.del(path);
  assert.equal((await admin.get(queue)).total, 0);
  assert.equal((await user.get(mine)).total, 0);
  await decide(admin, pending, 'approve', 409);
  await decide(admin, pending, 'reject', 409);
  await guest.get(path, 404);
  await user.get(path, 404);
  await readFile(app, photo, admin, 404);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM review_rejections').get().n, 0);
});

test('rejection erases content and files, leaving only a removable author receipt after restart', async (t) => {
  const { app, admin, user, guest } = await site(t);
  const other = await newWriter(app);
  await admin.put(settings, rules);
  const photo = await uploadFile(app, user);
  const { topic } = await user.post('topics', { ...flagged, media: [photo.id] });
  const path = 'topics/' + topic.id;
  const pending = await singleReview(admin);
  await decide(admin, pending, 'reject');
  await decide(admin, pending, 'approve', 409);
  await app.restart();
  assert.equal((await admin.get(queue)).total, 0);
  assert.equal((await guest.get('topics')).total, 0);
  assert.equal((await other.get(mine)).total, 0);
  await other.get(path, 404);
  await other.del(path, 404);
  const result = await user.get(mine);
  assert.equal(result.total, 1);
  const [receipt] = result.topics;
  assert.equal(receipt.id, topic.id);
  assert.equal(receipt.title, topic.title);
  assert.equal(receipt.reviewStatus, 'rejected');
  assert(!receipt.body);
  assert(!JSON.stringify(result).includes(flagged.body));
  assert(!JSON.stringify(result).includes(photo.id));
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM topics').get().n, 0);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM media').get().n, 0);
  await readFile(app, photo, user, 404);
  await user.del(path);
  assert.equal((await user.get(mine)).total, 0);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM review_rejections').get().n, 0);
});

test('reply approval, re-review, rejection and withdrawal are private and do not inflate activity', async (t) => {
  const { app, admin, user, guest } = await site(t);
  const writer = await newWriter(app);
  await admin.put(settings, rules);
  await writer.post('topics', draft);
  const photo = await uploadFile(app, user);
  const post = (body) => user.post('topics/1/replies', body);
  const { reply } = await post({ body: flagged.body, media: [photo.id] });
  const path = 'replies/' + reply.id;
  assert.equal(reply.reviewStatus, 'pending');
  for (const client of [guest, writer]) {
    const topic = await client.get('topics/1');
    assert.equal(topic.total, 0);
    assert.equal(topic.topic.replyCount, 0);
    assert.equal(topic.topic.lastActivityAt, topic.topic.createdAt);
    assert.equal(topic.replies.length, 0);
    assert(!JSON.stringify(topic).includes(flagged.body));
    assert.equal((await client.get('topics?sort=unanswered')).total, 1);
    assert.equal((await client.get('state')).stats.replies, 0);
    await readFile(app, photo, client, 404);
  }
  assert.equal((await user.get(myReplies)).items[0].reviewStatus, 'pending');
  assert.equal((await user.get('topics/1')).myReviews[0].id, reply.id);
  assert.equal((await writer.get(myReplies)).total, 0);
  const first = await singleReview(admin);
  assert.equal(first.kind, 'reply');
  assert.equal(first.title, draft.title);
  assert.equal(first.topicId, 1);
  assert.deepEqual(first.media, [photo]);
  await readFile(app, photo, admin, 206);
  await decide(admin, first, 'approve');
  assert.equal((await user.get(myReplies)).total, 0);
  assert.equal((await guest.get('topics/1')).replies[0].body, flagged.body);
  await readFile(app, photo, guest, 206);
  const changed = await user.patch(path, { body: '待审核 reply' });
  assert.equal(changed.reply.reviewStatus, 'pending');
  await readFile(app, photo, guest, 404);
  await readFile(app, photo, writer, 404);
  assert.equal((await guest.get('topics/1')).total, 0);
  await decide(admin, first, 'reject', 409);
  await decide(admin, await singleReview(admin), 'reject');
  const receipt = (await user.get(myReplies)).items[0];
  assert.equal(receipt.reviewStatus, 'rejected');
  assert(!receipt.body);
  assert.deepEqual(receipt.media, []);
  assert.equal((await user.get('topics/1')).myReviews[0].reviewStatus, 'rejected');
  await readFile(app, photo, admin, 404);
  await user.del(path);
  assert.equal((await user.get(myReplies)).total, 0);
  const next = await post({ body: flagged.body });
  const pending = await singleReview(admin);
  await admin.patch('topics/1', { locked: true });
  await user.del('replies/' + next.reply.id);
  await decide(admin, pending, 'approve', 409);
  assert.equal((await admin.get(queue)).total, 0);
  assert.equal((await user.get(myReplies)).total, 0);
});

test('reviewing a parent conceals edits from reply receipts, then rejecting it clears all descendants', async (t) => {
  const { app, admin, user, guest } = await site(t);
  const writer = await newWriter(app);
  await admin.put(settings, rules);
  await writer.post('topics', draft);
  const image = await uploadFile(app, user);
  await user.post('topics/1/replies', { body: 'Visible before edit', media: [image.id] });
  await user.post('topics/1/replies', { body: flagged.body });
  await decide(admin, await singleReview(admin), 'reject');
  await user.post('topics/1/replies', { body: flagged.body });
  assert.equal((await user.get(myReplies)).total, 2);
  const title = '待审核 private new title';
  await writer.patch('topics/1', { title });
  assert.equal((await guest.get('state')).stats.replies, 0);
  await readFile(app, image, guest, 404);
  const history = await user.get(myReplies);
  assert(!JSON.stringify(history).includes(title));
  assert(history.items.every((item) => item.topicId === null));
  const { items } = await admin.get(queue);
  const pending = items.find((item) => item.kind === 'reply');
  await decide(
    admin,
    items.find((item) => item.kind === 'topic'),
    'reject',
  );
  await decide(admin, pending, 'approve', 409);
  assert.equal((await admin.get(queue)).total, 0);
  assert.equal((await user.get(myReplies)).total, 0);
  assert.equal((await writer.get(mine)).topics[0].reviewStatus, 'rejected');
  assert.deepEqual(app.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('the author history merges receipts, pending submissions and published topics across pages', async (t) => {
  const { user, admin, guest } = await site(t);
  await admin.put(settings, rules);
  await user.post('topics', draft);
  for (let i = 0; i < 21; i++) await user.post('topics', { ...flagged, title: 'Post ' + i });
  const first = await admin.get(queue);
  const second = await admin.get(queue + '?page=2');
  assert.equal(first.total, 21);
  assert.equal(first.items.length, 20);
  assert.equal(second.items.length, 1);
  assert.equal(new Set([...first.items, ...second.items].map((item) => item.id)).size, 21);
  await decide(admin, first.items[0], 'reject');
  await decide(admin, first.items[1], 'approve');
  const list = await user.get(mine);
  const more = await user.get(mine + '&page=2');
  assert.equal(list.total, 22);
  const rows = [...list.topics, ...more.topics];
  assert.equal(new Set(rows.map((row) => row.id)).size, 22);
  assert.equal(rows.filter((row) => row.reviewStatus === 'rejected').length, 1);
  assert.equal(rows.filter((row) => row.reviewStatus === 'pending').length, 19);
  assert.equal((await guest.get('topics')).total, 2);
  assert.equal((await admin.get(queue)).total, 19);
});

test('search and category filters keep author receipts separate from public and moderator listings', async (t) => {
  const { app, admin, user, guest } = await site(t);
  const other = await newWriter(app);
  await admin.post('admin/moderators', {
    userId: 2,
    categoryId: 1,
    permissions: ['readRestricted', 'edit', 'delete'],
  });
  await admin.put(settings, rules);
  await user.post('topics', { ...draft, title: 'Match published' });
  await user.post('topics', { ...flagged, title: 'Match rejected' });
  await decide(admin, await singleReview(admin), 'reject');
  await user.post('topics', { ...flagged, title: 'Match pending' });
  await user.post('topics', { ...flagged, title: 'Match another category', categoryId: 2 });
  await other.post('topics', { ...flagged, title: 'Match another author' });
  const search = mine + '&q=mATch&category=1';
  const filtered = await user.get(search);
  assert.equal(filtered.total, 3);
  assert.deepEqual(filtered.topics.map((item) => item.title).sort(), [
    'Match pending',
    'Match published',
    'Match rejected',
  ]);
  assert.equal((await user.get(search + '&page=2')).topics.length, 0);
  assert.equal((await user.get(mine + '&q=review&category=1')).total, 1);
  assert.equal((await other.get(search)).total, 1);
  for (const client of [admin, user]) {
    const panel = await client.get('admin/topics?filter=unanswered&category=1&q=match');
    assert.equal(panel.total, 1);
    assert.equal(panel.topics[0].title, 'Match published');
  }
  for (const sort of ['newest', 'latest', 'popular', 'unanswered']) {
    assert.equal((await guest.get('topics?sort=' + sort + '&q=match')).total, 1);
  }
  assert.equal((await admin.get('admin/overview')).recent.length, 1);
  assert.equal((await admin.get(queue)).total, 3);
});

test('a withdrawal racing with approve and reject always leaves an empty queue and no recoverable entry', async (t) => {
  const { app, admin, user, guest } = await site(t);
  await admin.put(settings, rules);
  for (const first of ['delete', 'approve', 'reject']) {
    const file = await uploadFile(app, user);
    const { topic } = await user.post('topics', { ...flagged, media: [file.id] });
    const item = await singleReview(admin);
    const path = 'topics/' + topic.id;
    const actions = ['delete', 'approve', 'reject'];
    actions.unshift(...actions.splice(actions.indexOf(first), 1));
    const results = await Promise.all(
      actions.map((action) =>
        action === 'delete' ? user.del(path) : decide(admin, item, action, [200, 409]),
      ),
    );
    assert.equal(results[actions.indexOf('delete')].ok, true);
    const decisions = results.filter((_, index) => actions[index] !== 'delete');
    assert(decisions.every((result) => result.ok || result.error === 'review_closed'));
    assert(decisions.filter((result) => result.ok).length <= 1);
    assert.equal((await admin.get(queue)).total, 0);
    assert.equal((await user.get(mine)).total, 0);
    await guest.get(path, 404);
    await readFile(app, file, admin, 404);
    await decide(admin, item, 'approve', 409);
  }
  assert.deepEqual(app.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('a concurrent approve and reject has exactly one winner for the queued version', async (t) => {
  const { admin, user, guest } = await site(t);
  await admin.put(settings, rules);
  await user.post('topics', flagged);
  const item = await singleReview(admin);
  const [approved, rejected] = await Promise.all([
    decide(admin, item, 'approve', [200, 409]),
    decide(admin, item, 'reject', [200, 409]),
  ]);
  assert.equal([approved, rejected].filter((result) => result.ok).length, 1);
  assert.equal([approved, rejected].filter((result) => result.error === 'review_closed').length, 1);
  assert.equal((await admin.get(queue)).total, 0);
  assert.equal((await guest.get('topics')).total, approved.ok ? 1 : 0);
  assert.equal((await user.get(mine)).topics[0].reviewStatus, approved.ok ? 'published' : 'rejected');
});
