import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { databaseConfig } from '../server/database.mjs';
import { compile } from '../server/database-sql.mjs';
import { openDatabase, installed, initialize, transaction } from '../server/db.mjs';
import { testGuard } from './test-guard.mjs';
import { createForum } from '../server/index.mjs';

test('storage engine selection is server-only, opt-in and rejects insecure or ambiguous URLs', () => {
  assert.equal(databaseConfig({ DATABASE_URL: 'ignored' }), null);
  const password = randomUUID();
  const postgres = 'postgresql://app:' + password + '@database.example.test/forum';
  const conf = databaseConfig({ FORUM_DB: 'postgresql', DATABASE_URL: postgres });
  assert.equal(conf.options.ssl.rejectUnauthorized, true);
  assert.equal(conf.options.port, 5432);
  for (const options of [
    { FORUM_DB: 'unknown' },
    { FORUM_DB: 'mysql', DATABASE_URL: postgres },
    { FORUM_DB: 'postgresql', DATABASE_URL: postgres + '?sslmode=disable' },
    { FORUM_DB: 'postgresql', DATABASE_URL: postgres, DB_SSL: 'disable' },
    { FORUM_DB: 'postgresql', DATABASE_URL: 'postgres://x:' + password + '@localhost/postgres' },
    { FORUM_DB: 'mysql', DATABASE_URL: 'mysql://u:' + password + '@127.0.0.1:3306/mysql' },
    { FORUM_DB: 'mysql' },
  ])
    assert.throws(
      () => databaseConfig(options),
      (err) => !err.message.includes(password),
    );
});

test('both dialects keep values out of SQL and preserve repeated named bindings', () => {
  const search = "中文 😀 ? :id ' quote";
  for (const pg of [true, false]) {
    const q = compile(
      'SELECT id FROM users WHERE instr(name_key,:q) OR instr(email,:q) LIMIT :n OFFSET :offset',
      pg,
    );
    assert.deepEqual(q.bind([{ q: search, n: 20, offset: 0 }]), [search, search, 20, 0]);
    assert(!q.sql.includes(search));
    assert(!q.sql.includes(':q'));
    const statement = compile('SELECT * FROM users WHERE email=?', pg);
    assert.deepEqual(statement.bind([search]), [search]);
    assert.throws(() => statement.bind([]));
  }
});

// Opt in only with dedicated, pre-created, disposable databases. Tests never
// create/drop a database and never read DATABASE_URL from the production env.
for (const engine of ['postgresql', 'mysql']) {
  const url = process.env['FORUM_TEST_' + engine.toUpperCase() + '_URL'];
  test(
    engine + ' server preserves transactions, discussions, membership and sessions across restarts',
    {
      skip:
        !url && 'Set a dedicated FORUM_TEST_' + engine.toUpperCase() + '_URL to run this integration test',
    },
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'forum-db-test-'));
      const env = {
        FORUM_DB: engine,
        DATABASE_URL: url,
        DATA_DIR: dir,
        DB_SSL: process.env.FORUM_TEST_DB_SSL || 'verify-full',
        DB_SSL_CA_FILE: process.env.FORUM_TEST_DB_CA,
        DB_MYSQL_PUBLIC_KEY_FILE: process.env.FORUM_TEST_MYSQL_PUBLIC_KEY_FILE,
      };
      assert.match(databaseConfig(env).options.database, /^oswiigo_test_[a-f0-9]{10,32}$/);
      let app, base;
      async function start() {
        app = createForum({ env, authGuard: testGuard });
        app.server.listen(0, '127.0.0.1');
        await once(app.server, 'listening');
        base = 'http://127.0.0.1:' + app.server.address().port;
      }
      async function stop() {
        if (app?.server.listening) await new Promise((resolve) => app.server.close(resolve));
      }
      t.after(async () => {
        await stop();
        rmSync(dir, { recursive: true, force: true });
      });
      function client() {
        let cookie = '';
        const request = async (method, path, data, status = 200) => {
          const image = Buffer.isBuffer(data);
          const response = await fetch(base + '/api/' + path, {
            method,
            headers: {
              'Content-Type': image ? 'image/png' : 'application/json',
              Origin: base,
              Cookie: cookie,
            },
            body: image ? data : JSON.stringify(data),
          });
          const value = await response.json();
          assert.equal(response.status, status, method + ' ' + path + ' ' + (value.error || ''));
          if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
          return value;
        };
        request.image = async (image, status = 200) => {
          const response = await fetch(base + image.url, { headers: { Cookie: cookie } });
          assert.equal(response.status, status);
          assert.match(response.headers.get('cache-control'), /no-store/);
          const content = Buffer.from(await response.arrayBuffer());
          if (status === 200) assert.deepEqual(content, Buffer.from(png, 'base64'));
        };
        return request;
      }
      const admin = client(),
        guest = client(),
        member = client();
      const owner = {
        name: 'Test Forum',
        username: '管理员',
        email: 'admin@example.test',
        password: randomUUID(),
      };
      const db = openDatabase(dir, env);
      try {
        assert.equal(installed(db), false, 'Provide a fresh empty database for each run');
        assert.throws(() => openDatabase(dir, env), /Another forum process/);
        assert.throws(() =>
          initialize(
            db,
            { ...owner, description: '', theme: 'ocean', language: 'en', registrationOpen: true },
            owner,
            null,
          ),
        );
        assert.equal(installed(db), false);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM categories').get().n, 0);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM forum_installation').get().n, 0);
      } finally {
        db.close();
      }
      await start();
      const setup = await guest('GET', 'state');
      assert.equal(setup.database, engine);
      assert.equal(setup.databaseLocked, true);
      assert(!JSON.stringify(setup).includes(url));
      assert.deepEqual(await admin('POST', 'setup/database', {}), { ok: true, database: engine });
      await admin('POST', 'setup/database', { database: { engine: 'sqlite' } }, 400);
      await admin('POST', 'setup', { ...owner, database: { engine: 'sqlite' } }, 400);
      const state = await admin('POST', 'setup', { ...owner, FORUM_DB: 'sqlite' });
      assert.equal(state.categories.length, 4);
      assert.equal(state.edition, 'free');
      const marker = app.db.prepare('SELECT product,version FROM forum_schema WHERE id=1').get();
      assert.equal(marker.product, 'OsWiiGo Forum Free');
      assert.equal(marker.version, 1);
      assert.equal(app.db.engine, engine);
      assert.equal(existsSync(join(dir, 'forum.sqlite')), false);
      await admin('POST', 'setup', owner, 409);
      const png =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      for (let repeat = 0; repeat < 2; repeat++) {
        const result = await admin('PUT', 'logo', { dataUrl: 'data:image/png;base64,' + png });
        const response = await fetch(base + result.site.logoUrl);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(png, 'base64'));
      }
      assert.equal((await admin('DELETE', 'logo')).site.logoUrl, null);
      const path = 'topics';
      const writer = client();
      const author = await writer('POST', 'register', {
        username: 'Writer',
        email: 'writer@example.test',
        password: randomUUID(),
      });
      const photo = (await writer('POST', 'media', Buffer.from(png, 'base64'))).media;
      await admin.image(photo, 404);
      const privateTopic = {
        title: 'Restricted topic',
        categoryId: state.categories[0].id,
        body: "中文 😀 ? :id ' quote",
        media: [photo.id],
      };
      const rules = { enabled: true, keywords: ['中文', 'review this'] };
      await admin('PUT', 'admin/review/settings', rules);
      await admin('POST', path, privateTopic, 403);
      const { topic } = await writer('POST', path, privateTopic);
      const topicPath = path + '/' + topic.id;
      assert.equal(topic.reviewStatus, 'pending');
      assert.deepEqual(topic.media, [photo]);
      assert.equal((await writer('GET', 'topics?sort=mine')).topics[0].reviewStatus, 'pending');
      assert.equal((await guest('GET', 'topics')).total, 0);
      const authorProfile = 'profiles/' + author.user.id;
      assert.equal((await guest('GET', authorProfile)).profile.topicCount, 0);
      assert.equal((await guest('GET', 'feed?userId=' + author.user.id)).total, 0);
      assert.equal((await guest('GET', 'feed?scope=all')).total, 0);
      await guest('GET', topicPath, undefined, 404);
      await guest.image(photo, 404);
      await admin.image(photo);
      const [queued] = (await admin('GET', 'admin/review')).items;
      assert.deepEqual(queued.matchedKeywords, ['中文']);
      assert.equal(queued.author.id, author.user.id);
      assert.deepEqual(queued.media, [photo]);
      const approve = { decision: 'approve', reviewId: queued.reviewId };
      await admin('POST', 'admin/review/topic/' + topic.id, approve);
      await admin('POST', 'admin/review/topic/' + topic.id, approve, 409);
      assert.equal((await guest('GET', topicPath)).topic.reviewStatus, 'published');
      await guest.image(photo);
      await admin('PATCH', topicPath, { membersOnly: true });
      await guest.image(photo, 404);
      await admin('POST', topicPath + '/replies', { body: 'Administrative post' }, 403);
      await admin('PATCH', 'settings', { registrationMode: 'invite' });
      const { code } = await admin('POST', 'invites', {});
      const signup = await member('POST', 'register', {
        username: 'Member',
        email: 'member@example.test',
        password: randomUUID(),
        inviteCode: code,
      });
      assert.equal((await admin('GET', 'invites')).invites[0].status, 'used');
      await guest(
        'POST',
        'register',
        { username: 'Replay', email: 'other@example.test', password: randomUUID(), inviteCode: code },
        403,
      );
      const access = 'admin/memberships/' + signup.user.id;
      assert.equal((await member('GET', topicPath)).topic.restricted, true);
      assert.deepEqual((await member('GET', topicPath)).topic.media, []);
      await member.image(photo, 404);
      assert.equal((await member('GET', 'topics?q=' + encodeURIComponent(privateTopic.body))).total, 0);

      // The first category ID need not be 1 after rolling back initial setup on a server database.
      const { categoryId } = privateTopic;
      const moderatorPath = 'admin/moderators';
      const scopedSearch = 'topics?category=' + categoryId + '&q=' + encodeURIComponent(privateTopic.body);
      const perms = ['pin', 'delegate'];
      const { grant } = await admin('POST', moderatorPath, {
        userId: signup.user.id,
        categoryId,
        permissions: perms,
      });
      const grantPath = moderatorPath + '/' + grant.id;
      assert.deepEqual((await member('GET', 'state')).moderation, [{ categoryId, permissions: perms }]);
      assert.equal((await member('GET', 'admin/' + scopedSearch)).total, 0);
      await member('GET', 'admin/topics?category=' + state.categories[1].id, undefined, 403);
      await member('PATCH', topicPath, { pinned: true }, 403);
      const deputy = client();
      const deputySignup = await deputy('POST', 'register', {
        username: 'Deputy',
        email: 'second@example.test',
        password: randomUUID(),
        inviteCode: (await admin('POST', 'invites', {})).code,
      });
      const candidatePath = moderatorPath + '/candidates?category=' + categoryId;
      const userId = deputySignup.user.id;
      assert.deepEqual((await member('GET', candidatePath + '&q=DEPU')).users, [
        { id: userId, name: 'Deputy' },
      ]);
      assert.equal((await member('GET', candidatePath + '&q=second')).total, 0);
      const permissions = [...perms, 'readRestricted'];
      await member('POST', moderatorPath, { userId, categoryId, permissions }, 403);
      await admin('PATCH', grantPath, { permissions });
      const child = await member('POST', moderatorPath, { userId, categoryId, permissions });
      assert.deepEqual(child.grant.allowedPermissions, permissions);
      assert.deepEqual((await member('GET', candidatePath)).users, [{ id: author.user.id, name: 'Writer' }]);
      assert.equal((await member('GET', moderatorPath + '?category=' + categoryId)).grants[1].descendants, 1);
      for (const url of [scopedSearch, 'admin/' + scopedSearch]) {
        const visible = (await deputy('GET', url)).topics[0];
        assert.equal(visible.body, privateTopic.body);
        assert.deepEqual(visible.media, [photo]);
      }
      await deputy.image(photo);
      await deputy('PATCH', topicPath, { pinned: true });
      await admin('PATCH', grantPath, { permissions: perms });
      assert.deepEqual((await deputy('GET', 'state')).moderation, [{ categoryId, permissions: perms }]);
      assert.equal((await deputy('GET', scopedSearch)).total, 0);
      assert.equal((await deputy('GET', 'admin/' + scopedSearch)).total, 0);
      await deputy.image(photo, 404);
      await admin('PATCH', grantPath, { permissions: ['pin'] });
      assert.deepEqual((await deputy('GET', 'state')).moderation, []);
      await admin('DELETE', grantPath);
      assert.equal((await admin('GET', moderatorPath)).total, 0);

      const granted = await admin('PUT', access, { days: 30 });
      assert.equal(granted.membership.name, 'Supporter');
      const result = await member('GET', 'topics?sort=popular&q=' + encodeURIComponent(privateTopic.body));
      assert.equal(result.topics[0].body, privateTopic.body);
      const attachment = (await member('POST', 'media', Buffer.from(png, 'base64'))).media;
      await admin('PATCH', topicPath, { media: [photo.id, attachment.id] }, 400);
      const { reply } = await member('POST', topicPath + '/replies', {
        body: '回复',
        media: [attachment.id],
      });
      assert.deepEqual(reply.media, [attachment]);
      const replyLike = 'replies/' + reply.id + '/like';
      const memberProfile = 'profiles/' + signup.user.id;
      const memberFeed = 'feed?userId=' + signup.user.id;
      assert.equal((await writer('POST', replyLike, {})).reply.likeCount, 1);
      assert.equal((await writer('GET', topicPath)).replies[0].liked, true);
      const following = (await member('POST', authorProfile + '/follow', {})).profile;
      assert.equal(following.following, true);
      assert.equal(following.followerCount, 1);
      assert.equal((await guest('GET', memberProfile)).profile.followingCount, 1);
      assert.equal((await guest('GET', authorProfile + '/followers')).users[0].id, signup.user.id);
      assert.equal((await member('GET', memberProfile + '/following')).users[0].following, true);
      const shared = (await member('POST', topicPath + '/repost', {})).topic;
      assert.equal(shared.reposted, true);
      assert.equal(shared.repostCount, 1);
      assert.equal((await admin('GET', memberFeed)).topics[0].repostedBy.id, signup.user.id);
      assert.equal((await guest('GET', memberFeed)).total, 0);
      assert.equal((await guest('GET', memberProfile)).profile.repostCount, 0);
      assert.equal((await admin('GET', memberProfile)).profile.repostCount, 1);
      const timeline = await member('GET', 'feed?scope=following');
      assert.equal(timeline.total, 1);
      assert.equal(timeline.topics[0].author.following, true);
      assert.equal(timeline.topics[0].repostedBy, null);
      assert.equal((await admin('GET', 'feed?scope=all')).total, 1);
      await member.image(attachment);
      await guest.image(attachment, 404);
      for (const action of ['like', 'save']) await member('POST', topicPath + '/' + action, {});
      for (const sort of ['latest', 'popular', 'newest', 'saved'])
        assert.equal((await member('GET', 'topics?sort=' + sort)).topics[0].likeCount, 1);
      assert.equal((await member('GET', 'topics?sort=unanswered')).total, 0);
      const discussion = await member('GET', topicPath);
      assert.deepEqual(discussion.replies[0].media, [attachment]);
      assert.equal(discussion.replies[0].author.membership.name, granted.membership.name);
      assert.equal(discussion.topic.author.membership, null);
      const consoleData = await admin('GET', 'admin/overview');
      assert.deepEqual(consoleData.stats, { users: 4, topics: 1, replies: 1, members: 1 });
      assert.equal(consoleData.recent[0].id, topic.id);
      assert.equal(consoleData.categories[0].topics, 1);
      assert.equal(consoleData.activity.length, 14);
      for (const metric of ['topics', 'users', 'replies']) {
        assert.equal(
          consoleData.activity.reduce((sum, day) => sum + day[metric], 0),
          consoleData.stats[metric],
        );
      }
      await guest('GET', 'admin/overview', undefined, 401);
      await member('GET', 'admin/topics', undefined, 403);
      await admin('PATCH', topicPath, { pinned: true, locked: true });
      const moderation =
        'admin/topics?category=' + privateTopic.categoryId + '&q=' + encodeURIComponent(privateTopic.body);
      for (const filter of ['locked', 'pinned', 'members', 'unanswered']) {
        const list = await admin('GET', moderation + '&filter=' + filter);
        assert.equal(list.total, filter === 'unanswered' ? 0 : 1);
      }
      await admin('PATCH', topicPath, { pinned: false, locked: false });
      await stop();
      await start();
      const restored = await member('GET', topicPath);
      assert.equal(restored.topic.reposted, true);
      assert.equal(restored.topic.author.following, true);
      assert.equal(restored.replies[0].likeCount, 1);
      assert.equal(restored.replies[0].liked, false);
      assert.equal((await writer('POST', replyLike, {})).reply.likeCount, 0);
      assert.equal((await member('POST', topicPath + '/repost', {})).topic.reposted, false);
      assert.equal((await member('POST', authorProfile + '/follow', {})).profile.following, false);
      assert.equal((await member('GET', 'feed?scope=following')).total, 0);
      assert.equal((await admin('GET', memberFeed)).total, 0);
      assert.deepEqual(await admin('GET', 'admin/review/settings'), rules);
      const pending = await member('POST', topicPath + '/replies', { body: 'Please REVIEW THIS reply.' });
      const reviewId = (await admin('GET', 'admin/review')).items[0].reviewId;
      assert.equal((await writer('GET', topicPath)).topic.replyCount, 1);
      assert.equal((await member('GET', 'my/reviews')).items[0].reviewStatus, 'pending');
      await admin('POST', 'admin/review/reply/' + pending.reply.id, { decision: 'reject', reviewId });
      assert.equal((await member('GET', 'my/reviews')).items[0].reviewStatus, 'rejected');
      await member('DELETE', 'replies/' + pending.reply.id);
      assert.equal((await member('GET', 'my/reviews')).total, 0);
      const submission = await member('POST', path, { ...privateTopic, media: [] });
      const item = (await admin('GET', 'admin/review')).items[0];
      await admin('POST', 'admin/review/topic/' + submission.topic.id, {
        decision: 'reject',
        reviewId: item.reviewId,
      });
      const receipt = (await member('GET', 'topics?sort=mine')).topics[0];
      assert.equal(receipt.reviewStatus, 'rejected');
      assert.equal(receipt.title, submission.topic.title);
      assert(!receipt.body);
      await member('DELETE', 'topics/' + receipt.id);
      assert.equal((await member('GET', 'topics?sort=mine')).total, 0);
      assert.equal((await admin('GET', 'admin/review')).total, 0);
      assert.equal((await member('GET', topicPath)).replies[0].body, '回复');
      await member.image(photo);
      await member.image(attachment);
      await admin('DELETE', access);
      assert.equal((await member('GET', topicPath)).topic.restricted, true);
      await member.image(photo, 404);
      await member.image(attachment, 404);
      await admin('PUT', access, { days: 7 });
      assert.equal((await member('GET', topicPath)).topic.body, privateTopic.body);
      await admin('DELETE', topicPath);
      assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM media').get().n, 0);
      for (const image of [photo, attachment]) {
        await admin.image(image, 404);
        const file = join(dir, 'media', image.id);
        // File removal runs asynchronously after the database transaction.
        for (let i = 0; existsSync(file) && i < 50; i++) await wait(10);
        assert.equal(existsSync(file), false);
      }
      assert.equal((await guest('GET', 'state')).stats.replies, 0);
    },
  );
}
