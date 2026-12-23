import { communityIndexes, communityTables } from './community-schema.mjs';

// Both distributions import the same storage contract. DDL is deliberately
// independent of optional application modules. No entitlements are created here.
const previousFree = 0x4f574746;
const applicationId = 0x4f57474f;
const version = 6;

// Migrations run inside the caller's IMMEDIATE transaction. On first run the
// initial settings, owner and sections must commit with the schema, or not at all.
const migrations = [
  `CREATE TABLE site (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    language TEXT NOT NULL CHECK (language IN ('en','zh')),
    theme TEXT NOT NULL,
    registration_open INTEGER NOT NULL CHECK (registration_open IN (0,1))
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
  CREATE INDEX saves_topic ON saves(topic_id);`,
  // A post may reference a particular group.
  // NULL permits any member on a restricted topic.
  `ALTER TABLE topics ADD COLUMN required_plan_id INTEGER REFERENCES payment_plans(id);`,
  `ALTER TABLE site ADD COLUMN registration_mode TEXT NOT NULL DEFAULT 'open'
     CHECK (registration_mode IN ('open','closed','invite'));
   UPDATE site SET registration_mode=CASE WHEN registration_open=1 THEN 'open' ELSE 'closed' END;
   UPDATE site SET name='OsWiiGo Forum' WHERE name='Oswiigo Forum';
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
   ) STRICT;`,
  `CREATE TABLE moderator_grants (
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
  CREATE TABLE IF NOT EXISTS media (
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
  CREATE INDEX IF NOT EXISTS media_owner ON media(owner_id,topic_id,reply_id);
  CREATE INDEX IF NOT EXISTS media_topic ON media(topic_id,reply_id,created_at);
  CREATE INDEX IF NOT EXISTS media_reply ON media(reply_id);
  CREATE TABLE IF NOT EXISTS payment_alternates (
    plan_id INTEGER PRIMARY KEY REFERENCES payment_plans(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL
  ) STRICT;`,
  [
    ...Object.entries(communityTables('sqlite')).map(
      ([name, fields]) => 'CREATE TABLE ' + name + ' (' + fields + ') STRICT;',
    ),
    ...Object.entries(communityIndexes).map(
      ([name, target]) => 'CREATE INDEX ' + name + ' ON ' + target + ';',
    ),
  ].join('\n'),
];

const common = `
  CREATE TABLE IF NOT EXISTS forum_installation (
    id INTEGER PRIMARY KEY CHECK (id=1), installation_id TEXT NOT NULL UNIQUE
  ) STRICT;
  CREATE TABLE IF NOT EXISTS memberships (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS memberships_expiry ON memberships(expires_at);
  CREATE TABLE IF NOT EXISTS user_avatars (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    digest TEXT NOT NULL,
    mime TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg','image/webp')),
    content BLOB NOT NULL CHECK (length(content) BETWEEN 1 AND 524288)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS forum_license (
    id INTEGER PRIMARY KEY CHECK (id=1),
    installation_id TEXT NOT NULL UNIQUE,
    file TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS license_verification (
    id INTEGER PRIMARY KEY CHECK (id=1),
    license_id TEXT NOT NULL,
    proof TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS payment_plans (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, amountCents INTEGER NOT NULL,
        durationDays INTEGER NOT NULL, interval TEXT NOT NULL, color TEXT NOT NULL, active INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS payment_alternates (
        plan_id INTEGER PRIMARY KEY REFERENCES payment_plans(id) ON DELETE CASCADE,
        amount_cents INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS payment_orders (
        id TEXT PRIMARY KEY, userId INTEGER NOT NULL REFERENCES users(id), planId INTEGER NOT NULL REFERENCES payment_plans(id),
        planName TEXT NOT NULL, color TEXT NOT NULL, amountCents INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'USD',
        durationDays INTEGER NOT NULL, interval TEXT NOT NULL, provider TEXT NOT NULL, externalId TEXT, subscriptionId TEXT,
        subscriptionStatus TEXT, checkoutUrl TEXT, status TEXT NOT NULL DEFAULT 'pending', createdAt TEXT NOT NULL, paidAt TEXT, expiresAt TEXT,
        UNIQUE(provider,externalId), UNIQUE(provider,subscriptionId)
      );
      CREATE INDEX IF NOT EXISTS order_lookup ON payment_orders(userId,createdAt DESC);
      CREATE TABLE IF NOT EXISTS payment_receipts (
        provider TEXT NOT NULL, receipt TEXT NOT NULL, orderId TEXT NOT NULL REFERENCES payment_orders(id),
        paidAt TEXT NOT NULL, expiresAt TEXT NOT NULL, reversed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(provider,receipt)
      );
      CREATE INDEX IF NOT EXISTS payment_recurrences ON payment_receipts(orderId,expiresAt);
      CREATE TABLE IF NOT EXISTS payment_refunds (provider TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY(provider,receipt));
      CREATE TABLE IF NOT EXISTS payment_events (provider TEXT NOT NULL, eventId TEXT NOT NULL, handledAt TEXT NOT NULL,
        PRIMARY KEY(provider,eventId));
  CREATE INDEX IF NOT EXISTS membership_lookup ON payment_orders(userId,status,expiresAt DESC);
`;

const core = ['site', 'users', 'sessions', 'categories', 'topics', 'replies', 'likes', 'saves'];
const community = Object.keys(communityTables('sqlite'));
const unified = [...core, ...community, 'invites', 'site_logo', 'moderator_grants', 'media',
  'memberships', 'forum_installation', 'forum_license', 'license_verification', 'user_avatars',
  'payment_plans', 'payment_orders', 'payment_events', 'payment_receipts', 'payment_refunds', 'payment_alternates'];
const invalid = () => { throw new Error('Unrecognized database. Use an empty directory or restore the matching backup.'); };
const different = () => { throw new Error('This data directory belongs to a different installation.'); };
const hasColumn = (db,table,name) => db.prepare('PRAGMA table_info('+table+')').all().some((r)=>r.name===name);
export const schemaVersion = (db) => db.prepare('PRAGMA user_version').get().user_version;

function inspect(db, expected) {
  const v = schemaVersion(db);
  const marker = db.prepare('PRAGMA application_id').get().application_id;
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r=>r.name));
  if (v > version) throw new Error('This database requires a newer version of OsWiiGo Forum.');
  if (!v) {
    if (expected) different();
    if (marker || tables.size || db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").get()) invalid();
    return { v };
  }
  const legacy = v===1 && marker===previousFree;
  if (!legacy && (v<1 || (v===version ? marker!==applicationId : marker!==0))) invalid();
  const required = v===version ? unified : [
    ...core,
    ...(legacy || v>=3 ? ['invites','site_logo'] : []),
    ...(legacy || v>=4 ? ['moderator_grants','media'] : []),
    ...(legacy || v>=5 ? community : []),
    ...(legacy ? ['memberships','forum_installation'] : []),
  ];
  if (required.some(t=>!tables.has(t)) || !db.prepare('SELECT 1 FROM site WHERE id=1').get()) invalid();
  if ((v>=2) !== hasColumn(db,'topics','required_plan_id')) invalid();
  const lookup = name => tables.has(name) ? db.prepare('SELECT installation_id FROM '+name+' WHERE id=1').get()?.installation_id : null;
  const original=lookup(legacy ? 'forum_installation' : 'forum_license');
  const copy=lookup(legacy ? 'forum_license' : 'forum_installation');
  if (!original || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(original)
      || (expected && original!==expected) || ((copy || v===version) && copy!==original)) different();
  return { v,legacy,original };
}

// Called inside the same IMMEDIATE transaction as the initial owner record,
// or while holding the write lock on an existing database. Never recreate rows.
export function migrate(db, expected) {
  const {v,legacy,original} = inspect(db, expected);
  if (v===version) return;
  if (!legacy) {
    for (let i=v; i<migrations.length; i++) db.exec(migrations[i]);
  }
  db.exec(common);
  if (legacy) db.exec('ALTER TABLE topics ADD COLUMN required_plan_id INTEGER REFERENCES payment_plans(id)');
  if (!hasColumn(db, 'payment_orders', 'providerMode')) {
    db.exec("ALTER TABLE payment_orders ADD COLUMN providerMode TEXT NOT NULL DEFAULT 'sandbox'");
    db.exec("UPDATE payment_orders SET providerMode='manual' WHERE provider='admin'");
  }
  if (original) {
    const destination = legacy ? 'forum_license' : 'forum_installation';
    db.prepare('INSERT OR IGNORE INTO '+destination+'(id,installation_id) VALUES(1,?)').run(original);
  }
  if (db.prepare('PRAGMA foreign_key_check').get()) throw Error('Inconsistent database references. Restore a complete backup.');
  db.exec('PRAGMA application_id='+applicationId+'; PRAGMA user_version='+version);
  if (original) inspect(db, original);
}

export function prepareSqlite(db, expected, transaction) {
  // Reject a foreign disk before changing its journal mode. Re-check under lock.
  const { v } = inspect(db, expected);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
  if (v && v < version) transaction(db, () => migrate(db, expected));
}
