import { publicTopic, publicCounts } from './visibility.mjs';
import { communityIndexes, communityTables } from './community-schema.mjs';
import { databaseConfig, openExternal } from './database.mjs';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { moderationFor } from './moderators.mjs';

// Migrations run inside the caller's IMMEDIATE transaction. On first run the
// initial settings, owner and sections must commit with the schema, or not at all.
// "OWGF" identifies this schema independently of the version counter.
const applicationId = 0x4f574746;
const migrations = [
  [
    `PRAGMA application_id = ${applicationId};
  CREATE TABLE forum_installation (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    installation_id TEXT NOT NULL UNIQUE
  ) STRICT;
  CREATE TABLE site (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    language TEXT NOT NULL CHECK (language IN ('en','zh')),
    theme TEXT NOT NULL,
    registration_open INTEGER NOT NULL CHECK (registration_open IN (0,1)),
    registration_mode TEXT NOT NULL DEFAULT 'open' CHECK (registration_mode IN ('open','closed','invite'))
  ) STRICT;
  CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    name_key TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('member','admin')),
    banned INTEGER NOT NULL DEFAULT 0 CHECK (banned IN (0,1)),
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE memberships (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX memberships_expiry ON memberships(expires_at);
  CREATE TABLE sessions (
    digest TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE INDEX sessions_expiry ON sessions(expires_at);
  CREATE TABLE categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    name_key TEXT UNIQUE NOT NULL,
    description TEXT NOT NULL,
    color TEXT NOT NULL
  ) STRICT;
  CREATE TABLE topics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category_id INTEGER NOT NULL REFERENCES categories(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
    locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0,1)),
    members_only INTEGER NOT NULL DEFAULT 0 CHECK (members_only IN (0,1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX topics_category ON topics(category_id);
  CREATE INDEX topics_user ON topics(user_id);
  CREATE INDEX topics_recent ON topics(pinned DESC,created_at DESC);
  CREATE TABLE replies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX replies_topic ON replies(topic_id,created_at DESC);
  CREATE TABLE likes (
    topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (topic_id,user_id)
  ) STRICT;
  CREATE TABLE saves (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id,topic_id)
  ) STRICT;
  CREATE INDEX saves_topic ON saves(topic_id);
  CREATE TABLE invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    digest TEXT UNIQUE NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    used_by INTEGER REFERENCES users(id),
    revoked_at TEXT,
    CHECK ((used_at IS NULL) = (used_by IS NULL)),
    CHECK (used_at IS NULL OR revoked_at IS NULL)
  ) STRICT;
  CREATE TABLE site_logo (
    id INTEGER PRIMARY KEY CHECK (id=1),
    digest TEXT NOT NULL,
    mime TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg','image/webp')),
    content BLOB NOT NULL CHECK (length(content) BETWEEN 1 AND 524288)
  ) STRICT;
  CREATE TABLE moderator_grants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    grantor_id INTEGER NOT NULL REFERENCES users(id),
    category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
    permission_bits INTEGER NOT NULL CHECK (permission_bits BETWEEN 1 AND 511),
    UNIQUE(user_id,category_id),
    CHECK (user_id<>grantor_id)
  ) STRICT;
  CREATE INDEX moderator_parent ON moderator_grants(grantor_id,category_id);
  CREATE INDEX moderator_scope ON moderator_grants(category_id,id);
  CREATE TABLE media (
    id TEXT PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES users(id),
    topic_id INTEGER REFERENCES topics(id) ON DELETE CASCADE,
    reply_id INTEGER REFERENCES replies(id) ON DELETE CASCADE,
    position_index INTEGER NOT NULL DEFAULT 0,
    mime TEXT NOT NULL,
    byte_size INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    CHECK (topic_id IS NULL OR reply_id IS NULL)
  ) STRICT;
  CREATE INDEX media_owner ON media(owner_id,topic_id,reply_id);
  CREATE INDEX media_topic ON media(topic_id,reply_id,created_at);
  CREATE INDEX media_reply ON media(reply_id);`,
    ...Object.entries(communityTables('sqlite')).map(
      ([name, fields]) => 'CREATE TABLE ' + name + ' (' + fields + ') STRICT;',
    ),
    ...Object.entries(communityIndexes).map(
      ([name, target]) => 'CREATE INDEX ' + name + ' ON ' + target + ';',
    ),
  ].join('\n'),
];

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (!db.closed) db.exec('ROLLBACK');
    throw error;
  }
}

function schemaVersion(db) {
  return db.prepare('PRAGMA user_version').get().user_version;
}

function migrate(db) {
  for (let i = schemaVersion(db); i < migrations.length; i++) {
    db.exec(migrations[i]);
    db.exec('PRAGMA user_version = ' + (i + 1));
  }
}

export function openDatabase(dir, env = {}, expected) {
  const config = databaseConfig(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (config) return openExternal({ ...config, expected });
  const file = join(dir, 'forum.sqlite');
  const db = new DatabaseSync(file);
  try {
    chmodSync(file, 0o600);
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF;');
    const version = schemaVersion(db);
    const marker = db.prepare('PRAGMA application_id').get().application_id;
    if (version ? marker !== applicationId : marker !== 0)
      throw new Error('Unrecognized database. Use an empty DATA_DIR or an OsWiiGo Forum Free backup.');
    if (version > migrations.length)
      throw new Error('This database requires a newer version of OsWiiGo Forum Free.');
    if (!version && db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").get()) {
      throw new Error('Unrecognized database. Use an empty DATA_DIR or an OsWiiGo Forum Free backup.');
    }
    const identity = version && db.prepare('SELECT installation_id FROM forum_installation WHERE id=1').get();
    if (expected && identity?.installation_id !== expected)
      throw new Error('This data directory belongs to a different installation.');
    if (version && (!identity || !db.prepare('SELECT 1 FROM site WHERE id=1').get()))
      throw new Error('Incomplete database. Restore a backup.');
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
    if (version && version < migrations.length) transaction(db, () => migrate(db));
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function installed(db) {
  if (db.closed) throw new Error('Database session closed. Restart the forum.');
  return db.engine ? db.installed : schemaVersion(db) > 0;
}
export const keyOf = (name) => name.normalize('NFKC').toLowerCase();
export const insertUser = (db, { username, email }, hash, role) =>
  db
    .prepare('INSERT INTO users(name,name_key,email,password_hash,role,created_at) VALUES(?,?,?,?,?,?)')
    .run(username, keyOf(username), email, hash, role, new Date().toISOString()).lastInsertRowid;

const defaults = [
  ['General', '综合讨论', '#3372D6', 'Questions, stories and conversations', '交流经验，分享见闻'],
  ['Introductions', '新人报到', '#16866C', 'Introduce yourself to the community', '向社区介绍自己'],
  ['Help', '互助问答', '#CD7816', 'Ask a question or offer a solution', '提出问题，分享解决方法'],
  ['Feedback', '意见建议', '#8655BD', 'Ideas for improving the forum', '一起完善论坛'],
];

export function initialize(db, site, admin, hash, beforeCommit) {
  const id = transaction(db, () => {
    if (installed(db)) return null;
    if (!db.engine) migrate(db);
    db.prepare('INSERT INTO forum_installation(id,installation_id) VALUES(1,?)').run(randomUUID());
    db.prepare(
      'INSERT INTO site(name,description,language,theme,registration_open,registration_mode,id) VALUES(?,?,?,?,?,?,1)',
    ).run(
      site.name,
      site.description,
      site.language,
      site.theme,
      Number(site.registrationOpen),
      site.registrationMode ?? (site.registrationOpen ? 'open' : 'closed'),
    );
    const add = db.prepare('INSERT INTO categories(name,name_key,description,color) VALUES(?,?,?,?)');
    for (const [en, zh, color, enDesc, zhDesc] of defaults) {
      const name = site.language === 'zh' ? zh : en;
      add.run(name, keyOf(name), site.language === 'zh' ? zhDesc : enDesc, color);
    }
    const adminId = insertUser(db, admin, hash, 'admin');
    if (db.engine) db.prepare('UPDATE forum_schema SET installed=1 WHERE id=1').run();
    beforeCommit?.(db);
    return adminId;
  });
  if (db.engine && id) db.installed = true;
  return id;
}

export function readSite(db) {
  const site = db
    .prepare(
      `SELECT name, description, language, theme, registration_open AS registrationOpen,
         registration_mode AS registrationMode, (SELECT '/api/logo/' || digest FROM site_logo WHERE id=1) AS logoUrl
       FROM site WHERE id=1`,
    )
    .get();
  site.registrationOpen = Boolean(site.registrationOpen);
  return site;
}

export function state(db, user, requiresToken = false) {
  if (!installed(db))
    return {
      installed: false,
      database: db.engine || 'sqlite',
      databaseLocked: !!db.databaseLocked,
      edition: 'free',
      requiresToken,
      site: null,
      user: null,
      moderation: [],
      categories: [],
      stats: { users: 0, topics: 0, replies: 0 },
    };
  const categories = db
    .prepare(
      `SELECT c.id, c.name, c.description, c.color, COUNT(t.id) AS topicCount
    FROM categories c LEFT JOIN topics t ON t.category_id=c.id AND ${publicTopic} GROUP BY c.id ORDER BY c.id`,
    )
    .all();
  const stats = db.prepare(publicCounts).get();
  return {
    installed: true,
    edition: 'free',
    requiresToken: false,
    site: readSite(db),
    user,
    moderation: moderationFor(db, user),
    categories,
    stats,
  };
}
