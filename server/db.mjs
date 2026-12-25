import { publicTopic, publicCounts } from './visibility.mjs';
import { migrate, schemaVersion, prepareSqlite } from './sqlite-schema.mjs';
import { randomUUID } from 'node:crypto';
import { databaseConfig, openExternal } from './database.mjs';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { moderationFor } from './moderators.mjs';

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

export function openDatabase(dir, env = {}, expected) {
  const config = databaseConfig(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (config) return openExternal({ ...config, expected });
  const file = join(dir, 'forum.sqlite');
  const db = new DatabaseSync(file);
  try {
    chmodSync(file, 0o600);
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF;');
    prepareSqlite(db, expected, transaction);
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
    const identity = randomUUID();
    db.prepare('INSERT INTO forum_installation(id,installation_id) VALUES(1,?)').run(identity);
    db.prepare('INSERT INTO forum_license(id,installation_id) VALUES(1,?)').run(identity);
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

export const defaultSiteName = 'OswiiGo Forum';

export function readSite(db) {
  const site = db
    .prepare(
      `SELECT name, description, language, theme, registration_open AS registrationOpen,
         registration_mode AS registrationMode, (SELECT '/api/logo/' || digest FROM site_logo WHERE id=1) AS logoUrl
       FROM site WHERE id=1`,
    )
    .get();
  // Normalize only the exact previous default, without rewriting stored settings.
  if (site.name === 'OsWiiGo Forum') site.name = defaultSiteName;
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
