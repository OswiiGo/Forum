import { communityIndexes, communityTables } from './community-schema.mjs';
// External databases are dedicated to one forum. Create the schema before
// starting the setup transaction: MySQL DDL implicitly commits. Version 0
// identifies an interrupted, resumable bootstrap owned by this application.
// Persistent schema and MySQL lock identity shared with previous releases.
const marker = 'OsWiiGo Forum';
const legacyFree = marker + ' Free';
const version = 4;
const core = [
  'site',
  'users',
  'sessions',
  'categories',
  'topics',
  'replies',
  'likes',
  'saves',
  'invites',
  'site_logo',
];
const v1 = [
  'payment_plans',
  'forum_license',
  'license_verification',
  'payment_orders',
  'payment_receipts',
  'payment_refunds',
  'payment_events',
];
const v2 = ['moderator_grants', 'media', 'payment_alternates'];
const v3 = Object.keys(communityTables('postgresql'));
const v4 = ['memberships', 'forum_installation', 'user_avatars'];
const tables = [...core, ...v1, ...v2, ...v3, ...v4];

// An older marker must have every table from its own release. Extra known
// tables are allowed because an interrupted DDL sequence can be resumed.
function requiredTables(row) {
  if (!row.version) return [];
  if (row.product === legacyFree)
    return [...core, 'moderator_grants', 'media', ...v3, 'forum_installation', 'memberships'];
  return [core, v1, v2, v3, v4].slice(0, row.version + 1).flat();
}

async function identityOf(query, found, name) {
  if (!found.has(name)) return null;
  const { rows } = await query('SELECT installation_id FROM ' + name + ' WHERE id=1');
  return rows.length ? rows[0].installation_id : null;
}

async function checkInstallation(query, found, row, expected) {
  if (requiredTables(row).some((name) => !found.has(name))) return false;
  const site = found.has('site') && (await query('SELECT id FROM site WHERE id=1')).rows.length;
  if (!!site !== !!row.installed) return false;
  const primary = row.product === legacyFree ? 'forum_installation' : 'forum_license';
  const other = primary === 'forum_installation' ? 'forum_license' : 'forum_installation';
  const original = await identityOf(query, found, primary);
  const copy = await identityOf(query, found, other);
  if (!site) {
    // An interrupted installation can only return to the wizard if the
    // setup transaction never committed any user or identity.
    return (
      !expected &&
      original === null &&
      copy === null &&
      (!found.has('users') || !(await query('SELECT id FROM users LIMIT 1')).rows.length)
    );
  }
  if (!original || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(original)) return false;
  if (expected && original !== expected) return false;
  if (copy !== null && copy !== original) return false;
  return row.version < version || copy === original;
}

// The old Free schema predates the optional reference on topics. Check each
// step separately because MySQL commits every ALTER TABLE before the next one.
async function extendTopics(pg, query) {
  const column = await query(
    `SELECT 1 FROM information_schema.columns WHERE table_schema=${pg ? "'public'" : 'DATABASE()'}
     AND table_name='topics' AND column_name='required_plan_id'`,
  );
  if (!column.rows.length) await query('ALTER TABLE topics ADD COLUMN required_plan_id BIGINT');
  const foreignKey = await query(
    pg
      ? `SELECT 1 FROM pg_catalog.pg_constraint c
         JOIN pg_catalog.pg_attribute a ON a.attrelid=c.conrelid AND c.conkey=ARRAY[a.attnum]
         JOIN pg_catalog.pg_attribute b ON b.attrelid=c.confrelid AND c.confkey=ARRAY[b.attnum]
         WHERE c.contype='f' AND c.conrelid='public.topics'::regclass AND a.attname='required_plan_id'
           AND c.confrelid='public.payment_plans'::regclass AND b.attname='id'`
      : `SELECT 1 FROM information_schema.key_column_usage
         WHERE table_schema=DATABASE() AND table_name='topics' AND column_name='required_plan_id'
           AND referenced_table_schema=DATABASE() AND referenced_table_name='payment_plans' AND referenced_column_name='id'`,
  );
  if (!foreignKey.rows.length)
    await query('ALTER TABLE topics ADD FOREIGN KEY (required_plan_id) REFERENCES payment_plans(id)');
}

export async function bootstrap(engine, query, { mode, expected } = {}) {
  const pg = engine === 'postgresql';
  if (mode !== 'reader' && mode !== 'probe') {
    const occupied = await query(
      pg
        ? 'SELECT pg_try_advisory_lock(hashtext(current_database()), 188376744) AS held'
        : `SELECT GET_LOCK(SHA2(CONCAT('${marker}:',DATABASE()),256),0) AS held`,
    );
    if (!occupied.rows[0].held) return 'busy';
  }
  // HTTP-supplied credentials may only target an empty database. Repeat this
  // check under the writer lock even when a probe just succeeded.
  if (mode === 'fresh' || mode === 'probe') {
    const objects = await query(
      pg
        ? `SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
           WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema'
             AND c.relkind IN ('r','p','v','m','f','S') LIMIT 1`
        : 'SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() LIMIT 1',
    );
    if (objects.rows.length) return 'occupied';
    if (mode === 'probe') return false;
  }
  const list = await query(
    pg
      ? "SELECT table_name AS name FROM information_schema.tables WHERE table_schema='public'"
      : 'SELECT table_name AS name FROM information_schema.tables WHERE table_schema=DATABASE()',
  );
  const found = new Set(list.rows.map((row) => row.name));
  if (mode === 'fresh' && found.size) return 'occupied';
  if ((expected || mode === 'reader') && !found.has('forum_schema')) return 'incomplete';
  if (
    [...found].some((name) => name !== 'forum_schema' && !tables.includes(name)) ||
    (found.size && !found.has('forum_schema'))
  )
    return 'unknown';
  const tail = pg ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin';
  const create = async (table, body) => {
    if (found.has(table)) return;
    await query('CREATE TABLE IF NOT EXISTS ' + table + ' (' + body + ')' + tail);
    found.add(table);
  };
  if (!found.size) {
    // Publish the initial marker and its row together. MySQL supports
    // CREATE TABLE ... AS SELECT atomically for InnoDB on MySQL 8.4.
    const definition =
      'id INTEGER PRIMARY KEY CHECK (id=1), product VARCHAR(32) NOT NULL, version INTEGER NOT NULL, installed INTEGER NOT NULL CHECK (installed IN (0,1))';
    if (pg) {
      await query('BEGIN');
      await create('forum_schema', definition);
      await query(`INSERT INTO forum_schema VALUES(1,'${marker}',0,0)`);
      await query('COMMIT');
    } else {
      await query(
        'CREATE TABLE forum_schema (' +
          definition +
          ')' +
          tail +
          ` AS SELECT 1 AS id, '${marker}' AS product, 0 AS version, 0 AS installed`,
      );
      found.add('forum_schema');
    }
  }
  const row = (await query('SELECT product,version,installed FROM forum_schema WHERE id=1')).rows[0];
  if (
    !row ||
    ![marker, legacyFree].includes(row.product) ||
    !Number.isInteger(row.version) ||
    row.version < 0 ||
    row.version > (row.product === legacyFree ? 1 : version)
  )
    return 'unknown';
  if ((!row.version && row.installed) || (expected && !row.installed)) return 'incomplete';
  if (mode === 'reader' && (!expected || row.version !== version)) return 'incomplete';
  if (!(await checkInstallation(query, found, row, expected))) return 'incomplete';
  if (row.version === version) return !!row.installed;

  const existingTopics = found.has('topics');
  const id = pg ? 'BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY' : 'BIGINT AUTO_INCREMENT PRIMARY KEY';
  const serial = pg ? 'BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE' : 'BIGINT AUTO_INCREMENT UNIQUE';
  const content = pg ? 'BYTEA' : 'MEDIUMBLOB';
  const body = pg ? 'TEXT' : 'MEDIUMTEXT';
  const interval = pg ? '"interval"' : '`interval`';
  const fk = (field, table, del = '') => 'FOREIGN KEY (' + field + ') REFERENCES ' + table + '(id) ' + del;
  const cascade = (field, table) => fk(field, table, 'ON DELETE CASCADE');
  await create(
    'site',
    `id INTEGER PRIMARY KEY CHECK (id=1), name TEXT NOT NULL, description TEXT NOT NULL,
  language VARCHAR(2) NOT NULL CHECK(language IN('en','zh')), theme VARCHAR(24) NOT NULL,
  registration_open INTEGER NOT NULL CHECK(registration_open IN (0,1)),
  registration_mode VARCHAR(8) NOT NULL DEFAULT 'open' CHECK(registration_mode IN('open','closed','invite'))`,
  );
  await create(
    'users',
    `id ${id}, name TEXT NOT NULL, name_key VARCHAR(700) UNIQUE NOT NULL, email VARCHAR(254) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL, role VARCHAR(8) NOT NULL CHECK(role IN ('member','admin')),
  banned INTEGER NOT NULL DEFAULT 0 CHECK (banned IN (0,1)), created_at VARCHAR(32) NOT NULL`,
  );
  await create(
    'memberships',
    `user_id BIGINT PRIMARY KEY, expires_at VARCHAR(32) NOT NULL, ${cascade('user_id', 'users')}`,
  );
  await create(
    'sessions',
    `digest VARCHAR(64) PRIMARY KEY, user_id BIGINT NOT NULL, expires_at BIGINT NOT NULL, ${cascade('user_id', 'users')}`,
  );
  await create(
    'categories',
    `id ${id},name TEXT NOT NULL,name_key VARCHAR(700) UNIQUE NOT NULL,description TEXT NOT NULL,color VARCHAR(12) NOT NULL`,
  );
  await create(
    'payment_plans',
    `id ${pg ? 'BIGINT GENERATED BY DEFAULT AS IDENTITY (START WITH 2) PRIMARY KEY' : id}, name TEXT NOT NULL, description TEXT NOT NULL, amountCents INTEGER NOT NULL,
  durationDays INTEGER NOT NULL, ${interval} VARCHAR(8) NOT NULL, color VARCHAR(12) NOT NULL, active INTEGER NOT NULL CHECK(active IN(0,1))`,
  );
  await create(
    'topics',
    `id ${id},category_id BIGINT NOT NULL,user_id BIGINT NOT NULL,title TEXT NOT NULL,body ${body} NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN(0,1)),locked INTEGER NOT NULL DEFAULT 0 CHECK(locked IN(0,1)),
  members_only INTEGER NOT NULL DEFAULT 0 CHECK(members_only IN(0,1)), created_at VARCHAR(32) NOT NULL, updated_at VARCHAR(32) NOT NULL,
  required_plan_id BIGINT, ${fk('category_id', 'categories')},${fk('user_id', 'users')},${fk('required_plan_id', 'payment_plans')}`,
  );
  if (existingTopics) await extendTopics(pg, query);
  await create(
    'replies',
    `id ${id},topic_id BIGINT NOT NULL,user_id BIGINT NOT NULL,body ${body} NOT NULL,
  created_at VARCHAR(32) NOT NULL,updated_at VARCHAR(32) NOT NULL,${cascade('topic_id', 'topics')},${fk('user_id', 'users')}`,
  );
  for (const name of ['likes', 'saves'])
    await create(
      name,
      `topic_id BIGINT NOT NULL,user_id BIGINT NOT NULL,
  PRIMARY KEY(${name === 'likes' ? 'topic_id,user_id' : 'user_id,topic_id'}),${cascade('topic_id', 'topics')},${cascade('user_id', 'users')}`,
    );
  await create(
    'invites',
    `id ${id},digest VARCHAR(64) UNIQUE NOT NULL, created_at VARCHAR(32) NOT NULL,expires_at VARCHAR(32) NOT NULL,
  used_at VARCHAR(32),used_by BIGINT,revoked_at VARCHAR(32), ${fk('used_by', 'users')},
  CHECK ((used_at IS NULL)=(used_by IS NULL)),CHECK (used_at IS NULL OR revoked_at IS NULL)`,
  );
  await create(
    'site_logo',
    `id INTEGER PRIMARY KEY CHECK(id=1),digest VARCHAR(64) NOT NULL,
  mime VARCHAR(16) NOT NULL CHECK(mime IN ('image/png','image/jpeg','image/webp')),
  content ${content} NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 524288)`,
  );
  await create(
    'user_avatars',
    `user_id BIGINT PRIMARY KEY, digest VARCHAR(64) NOT NULL,
    mime VARCHAR(16) NOT NULL CHECK(mime IN ('image/png','image/jpeg','image/webp')),
    content ${content} NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 524288),
    ${cascade('user_id', 'users')}`,
  );
  await create(
    'forum_installation',
    'id INTEGER PRIMARY KEY CHECK(id=1), installation_id VARCHAR(36) UNIQUE NOT NULL',
  );
  await create(
    'forum_license',
    'id INTEGER PRIMARY KEY CHECK(id=1), installation_id VARCHAR(36) UNIQUE NOT NULL, file TEXT',
  );
  await create(
    'license_verification',
    'id INTEGER PRIMARY KEY CHECK(id=1),license_id VARCHAR(36) NOT NULL,proof TEXT NOT NULL',
  );
  await create(
    'payment_orders',
    `id VARCHAR(36) PRIMARY KEY,userId BIGINT NOT NULL,planId BIGINT NOT NULL,planName TEXT NOT NULL,
  color VARCHAR(12) NOT NULL,amountCents INTEGER NOT NULL,currency VARCHAR(3) NOT NULL DEFAULT 'USD',
  durationDays INTEGER NOT NULL,${interval} VARCHAR(8) NOT NULL,provider VARCHAR(16) NOT NULL,externalId VARCHAR(512),subscriptionId VARCHAR(512),
  subscriptionStatus VARCHAR(24),checkoutUrl TEXT,status VARCHAR(24) NOT NULL DEFAULT 'pending',createdAt VARCHAR(32) NOT NULL,
  paidAt VARCHAR(32),expiresAt VARCHAR(32),providerMode VARCHAR(12) NOT NULL DEFAULT 'sandbox',rowid ${serial},
  UNIQUE(provider,externalId),UNIQUE(provider,subscriptionId), ${fk('userId', 'users')},${fk('planId', 'payment_plans')}`,
  );
  await create(
    'payment_receipts',
    `provider VARCHAR(16) NOT NULL, receipt VARCHAR(512) NOT NULL,orderId VARCHAR(36) NOT NULL,
  paidAt VARCHAR(32) NOT NULL,expiresAt VARCHAR(32) NOT NULL,reversed INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(provider,receipt),${fk('orderId', 'payment_orders')}`,
  );
  await create(
    'payment_refunds',
    'provider VARCHAR(16) NOT NULL,receipt VARCHAR(512) NOT NULL,PRIMARY KEY(provider,receipt)',
  );
  await create(
    'payment_events',
    'provider VARCHAR(16) NOT NULL,eventId VARCHAR(512) NOT NULL,handledAt VARCHAR(32) NOT NULL,PRIMARY KEY(provider,eventId)',
  );
  // This step is idempotent. MySQL may commit each DDL statement before a
  // restart. Publish the new version only once all tables and indexes are ready.
  await create(
    'moderator_grants',
    `id ${id},user_id BIGINT NOT NULL,grantor_id BIGINT NOT NULL,category_id BIGINT NOT NULL,
    permission_bits INTEGER NOT NULL CHECK (permission_bits BETWEEN 1 AND 511),
    UNIQUE(user_id,category_id),CHECK (user_id<>grantor_id),
    ${fk('user_id', 'users')},${fk('grantor_id', 'users')},${cascade('category_id', 'categories')}`,
  );
  await create(
    'media',
    `id VARCHAR(36) PRIMARY KEY,owner_id BIGINT NOT NULL,topic_id BIGINT,reply_id BIGINT,
    position_index INTEGER NOT NULL DEFAULT 0,mime TEXT NOT NULL,byte_size INTEGER NOT NULL,created_at VARCHAR(32) NOT NULL,
    CHECK (topic_id IS NULL OR reply_id IS NULL),
    ${fk('owner_id', 'users')},${cascade('topic_id', 'topics')},${cascade('reply_id', 'replies')}`,
  );
  await create(
    'payment_alternates',
    `plan_id BIGINT PRIMARY KEY,amount_cents INTEGER NOT NULL,${cascade('plan_id', 'payment_plans')}`,
  );
  for (const [name, fields] of Object.entries(communityTables(engine))) await create(name, fields);
  const indexes = {
    ...communityIndexes,
    media_owner: 'media(owner_id,topic_id,reply_id)',
    media_topic: 'media(topic_id,reply_id,created_at)',
    media_reply: 'media(reply_id)',
    moderator_parent: 'moderator_grants(grantor_id,category_id)',
    moderator_scope: 'moderator_grants(category_id,id)',
    memberships_expiry: 'memberships(expires_at)',
    sessions_user: 'sessions(user_id)',
    sessions_expiry: 'sessions(expires_at)',
    topics_category: 'topics(category_id)',
    topics_user: 'topics(user_id)',
    topics_recent: 'topics(pinned DESC,created_at DESC)',
    replies_topic: 'replies(topic_id,created_at DESC)',
    saves_topic: 'saves(topic_id)',
    order_lookup: 'payment_orders(userId,createdAt DESC)',
    membership_lookup: 'payment_orders(userId,status,expiresAt DESC)',
    payment_recurrences: 'payment_receipts(orderId,expiresAt)',
  };
  const existing = await query(
    pg
      ? "SELECT tablename AS relation_name,indexname AS name FROM pg_indexes WHERE schemaname='public'"
      : 'SELECT table_name AS relation_name,index_name AS name FROM information_schema.statistics WHERE table_schema=DATABASE()',
  );
  for (const [name, index] of Object.entries(indexes)) {
    const table = index.slice(0, index.indexOf('('));
    if (!existing.rows.some((r) => r.relation_name === table && r.name === name))
      await query('CREATE INDEX ' + name + ' ON ' + index);
  }

  // Keep the existing file and installation identity intact. Copy only the
  // missing row and publish the new product/version in the same transaction.
  await query('BEGIN');
  if (row.installed) {
    const from = row.product === legacyFree ? 'forum_installation' : 'forum_license';
    const to = from === 'forum_installation' ? 'forum_license' : 'forum_installation';
    if ((await identityOf(query, found, to)) === null)
      await query(`INSERT INTO ${to}(id,installation_id) SELECT id,installation_id FROM ${from} WHERE id=1`);
    if (!(await checkInstallation(query, found, { ...row, product: marker, version }, expected))) {
      await query('ROLLBACK');
      return 'incomplete';
    }
  }
  await query(`UPDATE forum_schema SET product='${marker}',version=${version} WHERE id=1`);
  await query('COMMIT');
  return !!row.installed;
}
