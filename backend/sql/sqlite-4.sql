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
) STRICT;
