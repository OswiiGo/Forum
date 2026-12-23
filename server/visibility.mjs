// These predicates deliberately use fixed SQL aliases. Apply them before
// searching, sorting, aggregating, or paginating any public result.
export const publicTopic = 'NOT EXISTS (SELECT 1 FROM review_queue qt WHERE qt.topic_id=t.id)';
export const publicReply = 'NOT EXISTS (SELECT 1 FROM review_queue qr WHERE qr.reply_id=r.id)';
export const publicCounts = `SELECT (SELECT COUNT(*) FROM users) AS users,
  (SELECT COUNT(*) FROM topics t WHERE ${publicTopic}) AS topics,
  (SELECT COUNT(*) FROM replies r JOIN topics t ON t.id=r.topic_id
     WHERE ${publicTopic} AND ${publicReply}) AS replies`;
