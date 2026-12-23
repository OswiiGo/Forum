import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initialize, insertUser, openDatabase } from '../server/db.mjs';

// Reconstruct each historical layout exclusively in disposable databases.
// The two originals recorded their installation identity in different tables.
const layouts = [
  {
    name: 'Free v1',
    version: 1,
    marker: 0x4f574746,
    identity: 'forum_installation',
    restore: `
      ALTER TABLE topics DROP COLUMN required_plan_id;
      DROP TABLE license_verification;
      DROP TABLE forum_license;
      DROP TABLE payment_receipts;
      DROP TABLE payment_orders;
      DROP TABLE payment_alternates;
      DROP TABLE payment_plans;
      DROP TABLE payment_events;
      DROP TABLE payment_refunds;
      INSERT INTO memberships VALUES (2,'2099-01-01T00:00:00.000Z');`,
  },
  {
    name: 'Forum v5',
    version: 5,
    marker: 0,
    identity: 'forum_license',
    restore: 'DROP TABLE forum_installation; DROP TABLE memberships; DROP INDEX membership_lookup;',
  },
];

// Compare constraints, foreign keys and indexes, ignoring SQL layout and on-disk page order.
function schema(db) {
  return db
    .prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY type,name')
    .all()
    .map(({ type, name, sql }) => [type, name, sql?.replace(/\s+/g, ' ').replace(/\s*([(),])\s*/g, '$1')]);
}

function stamp(db) {
  return [
    db.prepare('PRAGMA application_id').get().application_id,
    db.prepare('PRAGMA user_version').get().user_version,
  ];
}

function rows(db, layout) {
  const tables = ['site', 'users', 'sessions', 'categories', 'replies', 'likes', layout.identity];
  if (layout.version === 1) tables.push('memberships');
  return {
    topics: db
      .prepare('SELECT id,category_id,user_id,title,body,members_only,created_at,updated_at FROM topics')
      .all(),
    ...Object.fromEntries(tables.map((t) => [t, db.prepare('SELECT * FROM ' + t + ' ORDER BY rowid').all()])),
  };
}

function fixture(t, layout) {
  const dir = mkdtempSync(join(tmpdir(), 'forum-migration-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openDatabase(dir);
  try {
    initialize(
      db,
      {
        name: 'Garden club',
        description: 'Community',
        theme: 'forest',
        language: 'en',
        registrationOpen: true,
      },
      { username: 'Owner', email: 'owner@example.test' },
      randomUUID(),
    );
    const current = schema(db);
    insertUser(db, { username: 'Writer', email: 'writer@example.test' }, randomUUID(), 'member');
    db.prepare('INSERT INTO sessions VALUES(?,2,?)').run(randomUUID(), Date.now() + 86400000);
    db.exec(`
      INSERT INTO topics(category_id,user_id,title,body,members_only,created_at,updated_at)
        VALUES(1,2,'Garden','Previous content',1,'2025-01-01','2025-01-02');
      INSERT INTO replies(topic_id,user_id,body,created_at,updated_at)
        VALUES(1,2,'First reply','2025-01-03','2025-01-03');
      INSERT INTO likes VALUES (1,2);
      DROP TABLE user_avatars;
      ${layout.restore}
      PRAGMA application_id=${layout.marker};
      PRAGMA user_version=${layout.version};
    `);
    assert.deepEqual(stamp(db), [layout.marker, layout.version]);
    const id = db.prepare('SELECT installation_id FROM ' + layout.identity).get().installation_id;
    const raw = (callback) => {
      const disk = new DatabaseSync(join(dir, 'forum.sqlite'));
      try {
        callback(disk);
      } finally {
        disk.close();
      }
    };
    assert.equal(
      db
        .prepare('PRAGMA table_info(topics)')
        .all()
        .some((c) => c.name === 'required_plan_id'),
      layout.version === 5,
    );
    const content = rows(db, layout);
    function verifyUpgrade() {
      const updated = openDatabase(dir, {}, id);
      try {
        assert.deepEqual(stamp(updated), [0x4f57474f, 6]);
        assert.deepEqual(schema(updated), current);
        assert.deepEqual(rows(updated, layout), content);
        for (const table of ['forum_installation', 'forum_license']) {
          const saved = updated.prepare('SELECT installation_id FROM ' + table + ' WHERE id=1').get();
          assert.equal(saved.installation_id, id);
        }
        assert.deepEqual(updated.prepare('PRAGMA foreign_key_check').all(), []);
      } finally {
        updated.close();
      }
    }
    return { dir, id, raw, original: schema(db), verifyUpgrade };
  } finally {
    db.close();
  }
}

for (const layout of layouts) {
  test(layout.name + ' upgrades once, preserving records and matching a fresh installation', (t) => {
    const { dir, raw, original, verifyUpgrade } = fixture(t, layout);
    assert.throws(() => openDatabase(dir, {}, randomUUID()), /different installation/);
    raw((db) => assert.deepEqual(schema(db), original));
    verifyUpgrade();
    verifyUpgrade(); // Reopening the upgraded database must be idempotent.
    raw((db) => db.prepare('UPDATE forum_installation SET installation_id=?').run(randomUUID()));
    assert.throws(() => openDatabase(dir), /different installation/);
    raw((db) => db.exec('DELETE FROM forum_installation'));
    assert.throws(() => openDatabase(dir), /different installation/);
  });

  test(
    layout.name + ' rolls back schema changes on a late reference failure and retries after repair',
    (t) => {
      const { dir, id, raw, original, verifyUpgrade } = fixture(t, layout);
      raw((db) => db.exec('PRAGMA foreign_keys=OFF; UPDATE replies SET topic_id=999'));
      assert.throws(() => openDatabase(dir, {}, id), /Inconsistent database references/);
      raw((db) => {
        assert.deepEqual(stamp(db), [layout.marker, layout.version]);
        assert.deepEqual(schema(db), original);
        assert.equal(db.prepare('SELECT topic_id FROM replies').get().topic_id, 999);
        db.exec('UPDATE replies SET topic_id=1');
      });
      verifyUpgrade();
    },
  );
}
