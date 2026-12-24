CREATE TABLE follows (user_id INTEGER NOT NULL, target_id INTEGER NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY(user_id,target_id), CHECK(user_id<>target_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (target_id) REFERENCES users(id) ON DELETE CASCADE) STRICT;

CREATE TABLE reposts (topic_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY(topic_id,user_id),
      FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) STRICT;

CREATE TABLE reply_likes (reply_id INTEGER NOT NULL,user_id INTEGER NOT NULL,
      PRIMARY KEY(reply_id,user_id),
      FOREIGN KEY (reply_id) REFERENCES replies(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) STRICT;

CREATE TABLE review_settings (id INTEGER PRIMARY KEY CHECK(id=1),
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), terms_json TEXT NOT NULL) STRICT;

CREATE TABLE review_queue (id TEXT PRIMARY KEY,
      topic_id INTEGER UNIQUE, reply_id INTEGER UNIQUE,
      matched_json TEXT NOT NULL, submitted_at TEXT NOT NULL,
      CHECK ((topic_id IS NULL) <> (reply_id IS NULL)),
      FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE CASCADE,
      FOREIGN KEY (reply_id) REFERENCES replies(id) ON DELETE CASCADE) STRICT;

CREATE TABLE review_rejections (kind TEXT NOT NULL CHECK(kind IN ('topic','reply')),
      post_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
      topic_id INTEGER, category_id INTEGER, title TEXT NOT NULL,
      created_at TEXT NOT NULL, reviewed_at TEXT NOT NULL,
      PRIMARY KEY (kind,post_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE CASCADE) STRICT;

CREATE INDEX followers_recent ON follows(target_id,created_at DESC,user_id);

CREATE INDEX following_recent ON follows(user_id,created_at DESC,target_id);

CREATE INDEX repost_author ON reposts(user_id,created_at DESC,topic_id);

CREATE INDEX repost_topic ON reposts(topic_id,created_at DESC,user_id);

CREATE INDEX review_order ON review_queue(submitted_at,id);

CREATE INDEX review_author ON review_rejections(user_id,kind,reviewed_at);

CREATE INDEX review_parent ON review_rejections(topic_id);
