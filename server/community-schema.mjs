export function communityTables(engine) {
  const sqlite = engine === 'sqlite';
  const number = sqlite ? 'INTEGER' : 'BIGINT';
  const str = (size) => (sqlite ? 'TEXT' : 'VARCHAR(' + size + ')');
  const long = engine === 'mysql' ? 'MEDIUMTEXT' : 'TEXT';
  return {
    follows: `user_id ${number} NOT NULL, target_id ${number} NOT NULL, created_at ${str(32)} NOT NULL,
      PRIMARY KEY(user_id,target_id), CHECK(user_id<>target_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (target_id) REFERENCES users(id) ON DELETE CASCADE`,
    reposts: `topic_id ${number} NOT NULL, user_id ${number} NOT NULL, created_at ${str(32)} NOT NULL,
      PRIMARY KEY(topic_id,user_id),
      FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`,
    reply_likes: `reply_id ${number} NOT NULL,user_id ${number} NOT NULL,
      PRIMARY KEY(reply_id,user_id),
      FOREIGN KEY (reply_id) REFERENCES replies(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`,
    review_settings: `id INTEGER PRIMARY KEY CHECK(id=1),
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), terms_json ${long} NOT NULL`,
    // Withdrawing a submission cancels its review in the same transaction.
    review_queue: `id ${str(36)} PRIMARY KEY,
      topic_id ${number} UNIQUE, reply_id ${number} UNIQUE,
      matched_json ${long} NOT NULL, submitted_at ${str(32)} NOT NULL,
      CHECK ((topic_id IS NULL) <> (reply_id IS NULL)),
      FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE CASCADE,
      FOREIGN KEY (reply_id) REFERENCES replies(id) ON DELETE CASCADE`,
    // A rejection is a private receipt. No post body, file or matched rule
    // survives rejection. Only reply receipts reference a live parent topic.
    review_rejections: `kind ${str(5)} NOT NULL CHECK(kind IN ('topic','reply')),
      post_id ${number} NOT NULL, user_id ${number} NOT NULL,
      topic_id ${number}, category_id ${number}, title TEXT NOT NULL,
      created_at ${str(32)} NOT NULL, reviewed_at ${str(32)} NOT NULL,
      PRIMARY KEY (kind,post_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE CASCADE`,
  };
}
export const communityIndexes = {
  followers_recent: 'follows(target_id,created_at DESC,user_id)',
  following_recent: 'follows(user_id,created_at DESC,target_id)',
  repost_author: 'reposts(user_id,created_at DESC,topic_id)',
  repost_topic: 'reposts(topic_id,created_at DESC,user_id)',
  review_order: 'review_queue(submitted_at,id)',
  review_author: 'review_rejections(user_id,kind,reviewed_at)',
  review_parent: 'review_rejections(topic_id)',
};
