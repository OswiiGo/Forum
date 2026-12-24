CREATE TABLE IF NOT EXISTS site (id INTEGER PRIMARY KEY CHECK (id=1), name TEXT NOT NULL, description TEXT NOT NULL,
  language VARCHAR(2) NOT NULL CHECK(language IN('en','zh')), theme VARCHAR(24) NOT NULL,
  registration_open INTEGER NOT NULL CHECK(registration_open IN (0,1)),
  registration_mode VARCHAR(8) NOT NULL DEFAULT 'open' CHECK(registration_mode IN('open','closed','invite'))) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS users (id BIGINT AUTO_INCREMENT PRIMARY KEY, name TEXT NOT NULL, name_key VARCHAR(700) UNIQUE NOT NULL, email VARCHAR(254) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL, role VARCHAR(8) NOT NULL CHECK(role IN ('member','admin')),
  banned INTEGER NOT NULL DEFAULT 0 CHECK (banned IN (0,1)), created_at VARCHAR(32) NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS memberships (user_id BIGINT PRIMARY KEY, expires_at VARCHAR(32) NOT NULL, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS sessions (digest VARCHAR(64) PRIMARY KEY, user_id BIGINT NOT NULL, expires_at BIGINT NOT NULL, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS categories (id BIGINT AUTO_INCREMENT PRIMARY KEY,name TEXT NOT NULL,name_key VARCHAR(700) UNIQUE NOT NULL,description TEXT NOT NULL,color VARCHAR(12) NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS payment_plans (id BIGINT AUTO_INCREMENT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, amountCents INTEGER NOT NULL,
  durationDays INTEGER NOT NULL, `interval` VARCHAR(8) NOT NULL, color VARCHAR(12) NOT NULL, active INTEGER NOT NULL CHECK(active IN(0,1))) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS topics (id BIGINT AUTO_INCREMENT PRIMARY KEY,category_id BIGINT NOT NULL,user_id BIGINT NOT NULL,title TEXT NOT NULL,body MEDIUMTEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN(0,1)),locked INTEGER NOT NULL DEFAULT 0 CHECK(locked IN(0,1)),
  members_only INTEGER NOT NULL DEFAULT 0 CHECK(members_only IN(0,1)), created_at VARCHAR(32) NOT NULL, updated_at VARCHAR(32) NOT NULL,
  required_plan_id BIGINT, FOREIGN KEY (category_id) REFERENCES categories(id) ,FOREIGN KEY (user_id) REFERENCES users(id) ,FOREIGN KEY (required_plan_id) REFERENCES payment_plans(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS replies (id BIGINT AUTO_INCREMENT PRIMARY KEY,topic_id BIGINT NOT NULL,user_id BIGINT NOT NULL,body MEDIUMTEXT NOT NULL,
  created_at VARCHAR(32) NOT NULL,updated_at VARCHAR(32) NOT NULL,FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE CASCADE,FOREIGN KEY (user_id) REFERENCES users(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS likes (topic_id BIGINT NOT NULL,user_id BIGINT NOT NULL,
  PRIMARY KEY(topic_id,user_id),FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE CASCADE,FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS saves (topic_id BIGINT NOT NULL,user_id BIGINT NOT NULL,
  PRIMARY KEY(user_id,topic_id),FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE CASCADE,FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS invites (id BIGINT AUTO_INCREMENT PRIMARY KEY,digest VARCHAR(64) UNIQUE NOT NULL, created_at VARCHAR(32) NOT NULL,expires_at VARCHAR(32) NOT NULL,
  used_at VARCHAR(32),used_by BIGINT,revoked_at VARCHAR(32), FOREIGN KEY (used_by) REFERENCES users(id) ,
  CHECK ((used_at IS NULL)=(used_by IS NULL)),CHECK (used_at IS NULL OR revoked_at IS NULL)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS site_logo (id INTEGER PRIMARY KEY CHECK(id=1),digest VARCHAR(64) NOT NULL,
  mime VARCHAR(16) NOT NULL CHECK(mime IN ('image/png','image/jpeg','image/webp')),
  content MEDIUMBLOB NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 524288)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS user_avatars (user_id BIGINT PRIMARY KEY, digest VARCHAR(64) NOT NULL,
    mime VARCHAR(16) NOT NULL CHECK(mime IN ('image/png','image/jpeg','image/webp')),
    content MEDIUMBLOB NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 524288),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS forum_installation (id INTEGER PRIMARY KEY CHECK(id=1), installation_id VARCHAR(36) UNIQUE NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS forum_license (id INTEGER PRIMARY KEY CHECK(id=1), installation_id VARCHAR(36) UNIQUE NOT NULL, file TEXT) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS license_verification (id INTEGER PRIMARY KEY CHECK(id=1),license_id VARCHAR(36) NOT NULL,proof TEXT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS payment_orders (id VARCHAR(36) PRIMARY KEY,userId BIGINT NOT NULL,planId BIGINT NOT NULL,planName TEXT NOT NULL,
  color VARCHAR(12) NOT NULL,amountCents INTEGER NOT NULL,currency VARCHAR(3) NOT NULL DEFAULT 'USD',
  durationDays INTEGER NOT NULL,`interval` VARCHAR(8) NOT NULL,provider VARCHAR(16) NOT NULL,externalId VARCHAR(512),subscriptionId VARCHAR(512),
  subscriptionStatus VARCHAR(24),checkoutUrl TEXT,status VARCHAR(24) NOT NULL DEFAULT 'pending',createdAt VARCHAR(32) NOT NULL,
  paidAt VARCHAR(32),expiresAt VARCHAR(32),providerMode VARCHAR(12) NOT NULL DEFAULT 'sandbox',rowid BIGINT AUTO_INCREMENT UNIQUE,
  UNIQUE(provider,externalId),UNIQUE(provider,subscriptionId), FOREIGN KEY (userId) REFERENCES users(id) ,FOREIGN KEY (planId) REFERENCES payment_plans(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS payment_receipts (provider VARCHAR(16) NOT NULL, receipt VARCHAR(512) NOT NULL,orderId VARCHAR(36) NOT NULL,
  paidAt VARCHAR(32) NOT NULL,expiresAt VARCHAR(32) NOT NULL,reversed INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(provider,receipt),FOREIGN KEY (orderId) REFERENCES payment_orders(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS payment_refunds (provider VARCHAR(16) NOT NULL,receipt VARCHAR(512) NOT NULL,PRIMARY KEY(provider,receipt)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS payment_events (provider VARCHAR(16) NOT NULL,eventId VARCHAR(512) NOT NULL,handledAt VARCHAR(32) NOT NULL,PRIMARY KEY(provider,eventId)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS moderator_grants (id BIGINT AUTO_INCREMENT PRIMARY KEY,user_id BIGINT NOT NULL,grantor_id BIGINT NOT NULL,category_id BIGINT NOT NULL,
    permission_bits INTEGER NOT NULL CHECK (permission_bits BETWEEN 1 AND 511),
    UNIQUE(user_id,category_id),CHECK (user_id<>grantor_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ,FOREIGN KEY (grantor_id) REFERENCES users(id) ,FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS media (id VARCHAR(36) PRIMARY KEY,owner_id BIGINT NOT NULL,topic_id BIGINT,reply_id BIGINT,
    position_index INTEGER NOT NULL DEFAULT 0,mime TEXT NOT NULL,byte_size INTEGER NOT NULL,created_at VARCHAR(32) NOT NULL,
    CHECK (topic_id IS NULL OR reply_id IS NULL),
    FOREIGN KEY (owner_id) REFERENCES users(id) ,FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE CASCADE,FOREIGN KEY (reply_id) REFERENCES replies(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS payment_alternates (plan_id BIGINT PRIMARY KEY,amount_cents INTEGER NOT NULL,FOREIGN KEY (plan_id) REFERENCES payment_plans(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS follows (user_id BIGINT NOT NULL, target_id BIGINT NOT NULL, created_at VARCHAR(32) NOT NULL,
      PRIMARY KEY(user_id,target_id), CHECK(user_id<>target_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (target_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS reposts (topic_id BIGINT NOT NULL, user_id BIGINT NOT NULL, created_at VARCHAR(32) NOT NULL,
      PRIMARY KEY(topic_id,user_id),
      FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS reply_likes (reply_id BIGINT NOT NULL,user_id BIGINT NOT NULL,
      PRIMARY KEY(reply_id,user_id),
      FOREIGN KEY (reply_id) REFERENCES replies(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS review_settings (id INTEGER PRIMARY KEY CHECK(id=1),
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), terms_json MEDIUMTEXT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS review_queue (id VARCHAR(36) PRIMARY KEY,
      topic_id BIGINT UNIQUE, reply_id BIGINT UNIQUE,
      matched_json MEDIUMTEXT NOT NULL, submitted_at VARCHAR(32) NOT NULL,
      CHECK ((topic_id IS NULL) <> (reply_id IS NULL)),
      FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE CASCADE,
      FOREIGN KEY (reply_id) REFERENCES replies(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS review_rejections (kind VARCHAR(5) NOT NULL CHECK(kind IN ('topic','reply')),
      post_id BIGINT NOT NULL, user_id BIGINT NOT NULL,
      topic_id BIGINT, category_id BIGINT, title TEXT NOT NULL,
      created_at VARCHAR(32) NOT NULL, reviewed_at VARCHAR(32) NOT NULL,
      PRIMARY KEY (kind,post_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE INDEX followers_recent ON follows(target_id,created_at DESC,user_id);

CREATE INDEX following_recent ON follows(user_id,created_at DESC,target_id);

CREATE INDEX repost_author ON reposts(user_id,created_at DESC,topic_id);

CREATE INDEX repost_topic ON reposts(topic_id,created_at DESC,user_id);

CREATE INDEX review_order ON review_queue(submitted_at,id);

CREATE INDEX review_author ON review_rejections(user_id,kind,reviewed_at);

CREATE INDEX review_parent ON review_rejections(topic_id);

CREATE INDEX media_owner ON media(owner_id,topic_id,reply_id);

CREATE INDEX media_topic ON media(topic_id,reply_id,created_at);

CREATE INDEX media_reply ON media(reply_id);

CREATE INDEX moderator_parent ON moderator_grants(grantor_id,category_id);

CREATE INDEX moderator_scope ON moderator_grants(category_id,id);

CREATE INDEX memberships_expiry ON memberships(expires_at);

CREATE INDEX sessions_user ON sessions(user_id);

CREATE INDEX sessions_expiry ON sessions(expires_at);

CREATE INDEX topics_category ON topics(category_id);

CREATE INDEX topics_user ON topics(user_id);

CREATE INDEX topics_recent ON topics(pinned DESC,created_at DESC);

CREATE INDEX replies_topic ON replies(topic_id,created_at DESC);

CREATE INDEX saves_topic ON saves(topic_id);

CREATE INDEX order_lookup ON payment_orders(userId,createdAt DESC);

CREATE INDEX membership_lookup ON payment_orders(userId,status,expiresAt DESC);

CREATE INDEX payment_recurrences ON payment_receipts(orderId,expiresAt);
