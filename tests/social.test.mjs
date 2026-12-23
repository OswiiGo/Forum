import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { insertUser } from '../server/db.mjs';
import { draft, fixture, member, newWriter, owner, uploadFile } from './http-fixture.mjs';

const all = 'feed?scope=all';
const following = 'feed?scope=following';
const activity = (id) => 'feed?userId=' + id;
const profile = async (viewer, id) => (await viewer.get('profiles/' + id)).profile;
const follow = async (viewer, id) => (await viewer.post('profiles/' + id + '/follow')).profile;
const repost = async (viewer, id) => (await viewer.post('topics/' + id + '/repost')).topic;

async function site(t) {
  const app = await fixture(t);
  const admin = app.client();
  const user = app.client();
  await admin.post('setup', owner);
  await user.post('register', member);
  const writer = await newWriter(app);
  return { app, admin, user, writer, guest: app.client() };
}

test('profiles and follow lists expose public fields only, with viewer-specific relationships on authors', async (t) => {
  const { admin, user, writer, guest } = await site(t);
  await writer.post('topics', draft);
  await writer.post('topics/1/replies', { body: 'A second thought' });
  const original = await profile(guest, 3);
  assert.equal(original.id, 3);
  assert.equal(original.name, 'Writer');
  assert.equal(original.role, 'member');
  assert.equal(original.membership, null);
  assert.equal(original.following, false);
  assert.equal(original.topicCount, 1);
  assert.equal(original.repostCount, 0);
  assert.equal(original.followerCount, 0);
  assert.equal(original.followingCount, 0);
  assert(Number.isFinite(Date.parse(original.createdAt)));
  assert.doesNotMatch(JSON.stringify(original), /email|password|@example|banned|digest/i);
  await guest.post('profiles/3/follow', {}, 401);
  await user.post('profiles/2/follow', {}, 400);
  await guest.get('profiles/99999', 404);
  await guest.get(following, 401);
  await user.get('feed?scope=unknown', 400);
  await user.get('profiles/3/followers?page=0', 400);
  const followed = await follow(user, 3);
  assert.equal(followed.following, true);
  assert.equal(followed.followerCount, 1);
  assert.equal((await profile(guest, 3)).following, false);
  assert.equal((await profile(user, 2)).followingCount, 1);
  assert.equal((await follow(admin, 3)).followerCount, 2);
  const fans = await guest.get('profiles/3/followers');
  assert.equal(fans.total, 2);
  assert.deepEqual(fans.users.map((p) => p.id).sort(), [1, 2]);
  assert.doesNotMatch(JSON.stringify(fans), /email|password|@example|banned|digest/i);
  const contacts = await user.get('profiles/2/following');
  assert.equal(contacts.total, 1);
  assert.equal(contacts.users[0].id, 3);
  assert.equal(contacts.users[0].following, true);
  for (const [client, connected] of [
    [user, true],
    [guest, false],
    [writer, false],
  ]) {
    const { topic, replies } = await client.get('topics/1');
    assert.equal(topic.author.following, connected);
    assert.equal(replies[0].author.following, connected);
    assert.equal((await client.get('topics')).topics[0].author.following, connected);
  }
  assert.equal((await follow(user, 3)).following, false);
  assert.equal((await guest.get('profiles/3/followers')).total, 1);
  assert.equal((await user.get('profiles/2/following')).total, 0);
  assert.equal((await user.get(following)).total, 0);
});

test('topic and reply likes toggle independently of saves and reposts, with administrator restrictions', async (t) => {
  const { app, admin, user, writer, guest } = await site(t);
  await writer.post('topics', draft);
  await writer.post('topics/1/replies', { body: 'Reply one' });
  for (const url of ['topics/1/like', 'topics/1/repost', 'replies/1/like']) await guest.post(url, {}, 401);
  await admin.post('topics/1/repost', {}, 403);
  assert.equal((await user.post('topics/1/like')).topic.liked, true);
  assert.equal((await admin.post('topics/1/like')).topic.likeCount, 2);
  assert.equal((await user.post('topics/1/save')).topic.saved, true);
  assert.equal((await user.post('replies/1/like')).reply.liked, true);
  assert.equal((await admin.post('replies/1/like')).reply.likeCount, 2);
  const shared = await repost(user, 1);
  assert.equal(shared.reposted, true);
  assert.equal(shared.repostCount, 1);
  assert.equal(shared.saved, true);
  assert.equal(shared.liked, true);
  await app.restart();
  const thread = await guest.get('topics/1');
  assert.equal(thread.topic.likeCount, 2);
  assert.equal(thread.topic.liked, false);
  assert.equal(thread.topic.repostCount, 1);
  assert.equal(thread.topic.reposted, false);
  assert.equal(thread.replies[0].likeCount, 2);
  assert.equal(thread.replies[0].liked, false);
  assert.equal((await user.get('topics/1')).replies[0].liked, true);
  assert.equal((await user.post('replies/1/like')).reply.likeCount, 1);
  assert.equal((await user.post('topics/1/like')).topic.liked, false);
  assert.equal((await repost(user, 1)).reposted, false);
  const saved = (await user.get('topics?sort=saved')).topics[0];
  assert.equal(saved.likeCount, 1);
  assert.equal(saved.repostCount, 0);
  assert.equal((await user.post('topics/1/save')).topic.saved, false);
  await admin.del('replies/1');
  await user.post('replies/1/like', {}, 404);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM reply_likes').get().n, 0);
});

test('feeds rank by post or repost time, merging only activity within the selected scope', async (t) => {
  const { app, admin, user, writer, guest } = await site(t);
  await writer.post('topics', { ...draft, title: 'Old topic' });
  await user.post('topics', { ...draft, title: 'New topic' });
  // Keep timestamps distinct even on clocks with millisecond resolution.
  app.db.exec("UPDATE topics SET created_at='2025-01-0' || id || 'T00:00:00.000Z'");
  await admin.patch('topics/1', { pinned: true });
  await user.post('topics/1/replies', { body: 'Not a new post' });
  assert.deepEqual(
    (await guest.get(all)).topics.map((t) => t.id),
    [2, 1],
  );
  assert.equal((await admin.get(following)).total, 0);
  await follow(admin, 3);
  await repost(user, 1);
  const feed = await guest.get(all);
  assert.equal(feed.total, 2);
  assert.deepEqual(
    feed.topics.map((t) => t.id),
    [1, 2],
  );
  assert.equal(feed.topics[0].repostedBy.id, 2);
  assert.equal(feed.topics[0].author.id, 3);
  assert(Number.isFinite(Date.parse(feed.topics[0].repostedAt)));
  assert.equal(feed.topics[1].repostedBy, null);
  assert.equal(feed.topics[1].repostedAt, null);
  const authorsOnly = await admin.get(following);
  assert.equal(authorsOnly.total, 1);
  assert.equal(authorsOnly.topics[0].repostedBy, null);
  assert.equal((await guest.get(activity(3))).topics[0].repostedBy, null);
  assert.equal((await guest.get(activity(2))).topics[0].repostedBy.id, 2);
  await follow(admin, 2);
  assert.equal((await admin.get(following)).topics[0].repostedBy.id, 2);
  await follow(admin, 3);
  assert.equal((await admin.get(following)).total, 2);
  assert.equal((await profile(guest, 2)).repostCount, 1);
  await repost(user, 1);
  assert.deepEqual(
    (await guest.get(all)).topics.map((t) => t.id),
    [2, 1],
  );
  assert.deepEqual(
    (await admin.get(following)).topics.map((t) => t.id),
    [2],
  );
  assert.equal((await profile(guest, 2)).repostCount, 0);
  await repost(user, 1);
  await writer.del('topics/1');
  assert.equal((await guest.get(activity(2))).total, 1);
  assert.equal((await profile(guest, 2)).repostCount, 0);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM reposts').get().n, 0);
});

test('multiple reposts of one topic use the newest visible sharer and fall back on undo', async (t) => {
  const { app, admin, user, writer, guest } = await site(t);
  const reader = app.client();
  await reader.post('register', { username: 'Reader', email: 'also@example.test', password: randomUUID() });
  await writer.post('topics', draft);
  await follow(admin, 2);
  await repost(user, 1);
  app.db.exec("UPDATE reposts SET created_at='2025-01-01T00:00:00.000Z'");
  await repost(reader, 1);
  const combined = await guest.get(all);
  assert.equal(combined.total, 1);
  assert.equal(combined.topics[0].repostCount, 2);
  assert.equal(combined.topics[0].repostedBy.id, 4);
  assert.equal((await admin.get(following)).topics[0].repostedBy.id, 2);
  await follow(admin, 4);
  const both = await admin.get(following);
  assert.equal(both.total, 1);
  assert.equal(both.topics[0].repostedBy.id, 4);
  await repost(reader, 1);
  assert.equal((await guest.get(all)).topics[0].repostedBy.id, 2);
  assert.equal((await admin.get(following)).topics[0].repostedBy.id, 2);
});

test('suspending a member hides their profile and reposts while preserving the original post', async (t) => {
  const { admin, user, writer, guest } = await site(t);
  await writer.post('topics', draft);
  await follow(admin, 2);
  await repost(user, 1);
  assert.equal((await admin.get(following)).total, 1);
  await admin.patch('users/2', { banned: true });
  await guest.get('profiles/2', 404);
  await guest.get('profiles/2/followers', 404);
  await guest.get(activity(2), 404);
  assert.equal((await guest.get('profiles/1/following')).total, 0);
  assert.equal((await profile(admin, 1)).followingCount, 0);
  assert.equal((await admin.get(following)).total, 0);
  const visible = await guest.get(all);
  assert.equal(visible.total, 1);
  assert.equal(visible.topics[0].author.id, 3);
  assert.equal(visible.topics[0].repostedBy, null);
  assert.equal(visible.topics[0].repostCount, 0);
});

test('a members-only repost never reveals the sharing account or content to a non-member', async (t) => {
  const { app, admin, user, writer, guest } = await site(t);
  const reader = app.client();
  await reader.post('register', { username: 'Reader', email: 'reader@example.test', password: randomUUID() });
  const photo = await uploadFile(app, writer);
  await writer.post('topics', { ...draft, media: [photo.id] });
  await writer.post('topics/1/replies', { body: 'Private response' });
  await admin.patch('topics/1', { membersOnly: true });
  await follow(reader, 2);
  await user.post('topics/1/repost', {}, 403);
  await user.post('replies/1/like', {}, 403);
  await admin.put('admin/memberships/2', { days: 30 });
  await repost(user, 1);
  assert.equal((await admin.get(activity(2))).topics[0].repostedBy.id, 2);
  assert.equal((await profile(admin, 2)).repostCount, 1);
  for (const viewer of [guest, reader]) {
    assert.equal((await viewer.get(activity(2))).total, 0);
    assert.equal((await profile(viewer, 2)).repostCount, 0);
    for (const path of [all, activity(3)]) {
      const result = await viewer.get(path);
      assert.equal(result.total, 1);
      const [item] = result.topics;
      assert.equal(item.title, draft.title);
      assert.equal(item.restricted, true);
      assert.equal(item.repostedBy, null);
      assert.equal(item.repostedAt, null);
      assert.equal(item.repostCount, 0);
      assert.equal(item.body, '');
      assert.deepEqual(item.media, []);
      assert(!JSON.stringify(item).includes(photo.id));
    }
  }
  assert.equal((await reader.get(following)).total, 0);
  await admin.put('admin/memberships/4', { days: 30 });
  const shared = (await reader.get(following)).topics[0];
  assert.equal(shared.body, draft.body);
  assert.deepEqual(shared.media, [photo]);
  assert.equal(shared.repostedBy.id, 2);
  await admin.del('admin/memberships/4');
  assert.equal((await reader.get(following)).total, 0);
  assert.equal((await reader.get(activity(2))).total, 0);
  await admin.del('admin/memberships/2');
  assert.equal((await repost(user, 1)).reposted, false);
  await user.post('topics/1/repost', {}, 403);
  assert.equal((await profile(admin, 2)).repostCount, 0);
});

test('the review queue and private rejection receipts never appear on profiles or in feeds', async (t) => {
  const { admin, user, writer, guest } = await site(t);
  const queue = 'admin/review';
  await admin.put(queue + '/settings', { enabled: true, keywords: ['flagged'] });
  await writer.post('topics', draft);
  await writer.post('topics/1/replies', { body: 'Flagged comment' });
  await user.post('replies/1/like', {}, 404);
  const [pending] = (await admin.get(queue)).items;
  await admin.post(queue + '/reply/' + pending.id, { decision: 'approve', reviewId: pending.reviewId });
  await user.post('replies/1/like');
  await follow(admin, 2);
  await repost(user, 1);
  await writer.patch('topics/1', { body: 'Flagged revision' });
  await user.post('topics/1/repost', {}, 404);
  await user.post('replies/1/like', {}, 404);
  const item = (await admin.get(queue)).items[0];
  for (const status of ['pending', 'rejected']) {
    if (status === 'rejected')
      await admin.post(queue + '/topic/1', { decision: 'reject', reviewId: item.reviewId });
    assert.equal((await writer.get('topics?sort=mine')).topics[0].reviewStatus, status);
    for (const client of [admin, writer, user, guest]) {
      for (const path of [all, activity(2), activity(3)]) assert.equal((await client.get(path)).total, 0);
      assert.equal((await profile(client, 2)).repostCount, 0);
      assert.equal((await profile(client, 3)).topicCount, 0);
    }
    assert.equal((await admin.get(following)).total, 0);
  }
});

test('pagination counts unique posts after reposts and returns distinct contacts across pages', async (t) => {
  const { app, admin, user, writer, guest } = await site(t);
  await follow(admin, 2);
  await follow(admin, 3);
  for (let index = 0; index < 21; index++) {
    const person = { username: 'Account ' + index, email: 'account' + index + '@example.test' };
    const contact = insertUser(app.db, person, randomUUID(), 'member');
    await follow(user, contact);
    const { topic } = await writer.post('topics', { ...draft, title: 'Post ' + index });
    await repost(user, topic.id);
  }
  for (const [viewer, path] of [
    [guest, all],
    [admin, following],
    [guest, activity(2)],
  ]) {
    const first = await viewer.get(path);
    const second = await viewer.get(path + '&page=2');
    assert.equal(first.total, 21);
    assert.equal(first.topics.length, 20);
    assert.equal(second.topics.length, 1);
    assert.equal(new Set([...first.topics, ...second.topics].map((row) => row.id)).size, 21);
  }
  const list = await user.get('profiles/2/following');
  const more = await user.get('profiles/2/following?page=2');
  assert.equal(list.total, 21);
  assert.equal(more.users.length, 1);
  assert.equal(new Set([...list.users, ...more.users].map((row) => row.id)).size, 21);
});
