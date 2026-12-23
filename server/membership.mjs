// One time-limited group managed by forum administrators. Only the account
// owner and the user administration screen need the expiration timestamp.
const badge = Object.freeze({ name: 'Supporter', color: '#395BC0' });

export function memberships(db, ids, includeExpiry = false) {
  const unique = [...new Set(ids)];
  const result = new Map();
  if (!unique.length) return result;
  const params = unique.map(() => '?').join(',');
  const rows = db
    .prepare('SELECT user_id,expires_at FROM memberships WHERE expires_at>? AND user_id IN (' + params + ')')
    .all(new Date().toISOString(), ...unique);
  for (const row of rows)
    result.set(row.user_id, includeExpiry ? { ...badge, expiresAt: row.expires_at } : badge);
  return result;
}

export function membership(db, id, includeExpiry = true) {
  return memberships(db, [id], includeExpiry).get(id) ?? null;
}

export function memberCount(db) {
  return db
    .prepare(
      'SELECT COUNT(*) AS n FROM memberships m JOIN users u ON u.id=m.user_id WHERE u.banned=0 AND m.expires_at>?',
    )
    .get(new Date().toISOString()).n;
}
