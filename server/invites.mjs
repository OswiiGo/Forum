import { createHash, randomBytes } from 'node:crypto';
import { insertUser, keyOf, readSite, transaction } from './db.mjs';
import { credentials, fail, hashPassword, idOf, invalid, missing, requireAdmin } from './security.mjs';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const active = 'used_at IS NULL AND revoked_at IS NULL AND expires_at > ?';
const fields = `id, created_at AS createdAt, expires_at AS expiresAt,
  used_at AS usedAt, revoked_at AS revokedAt`;
function metadata(row) {
  const status = row.usedAt
    ? 'used'
    : row.revokedAt
      ? 'revoked'
      : row.expiresAt <= new Date().toISOString()
        ? 'expired'
        : 'active';
  return { ...row, status };
}

export function invites(db, user, method, pathId, input, query) {
  requireAdmin(user);
  if (method === 'GET' && !pathId) {
    const page = idOf(query.get('page') ?? 1, 'page');
    if (page > 1_000_000) invalid('page');
    const pageSize = 100;
    const total = db.prepare('SELECT COUNT(*) AS count FROM invites').get().count;
    const rows = db
      .prepare('SELECT ' + fields + ' FROM invites ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(pageSize, (page - 1) * pageSize);
    return { invites: rows.map(metadata), total, page, pageSize };
  }
  if (method === 'POST' && !pathId) {
    const { expiresInDays = 7 } = input;
    if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 365)
      invalid('expiresInDays');
    const code = randomBytes(24).toString('base64url');
    const now = Date.now();
    const created = new Date(now).toISOString();
    const expires = new Date(now + expiresInDays * 86_400_000).toISOString();
    const row = db
      .prepare('INSERT INTO invites(digest,created_at,expires_at) VALUES(?,?,?) RETURNING ' + fields)
      .get(digest(code), created, expires);
    return { invite: metadata(row), code };
  }
  if (method === 'DELETE' && pathId) {
    const now = new Date().toISOString();
    const result = db
      .prepare('UPDATE invites SET revoked_at=? WHERE id=? AND ' + active)
      .run(now, idOf(pathId), now);
    if (!result.changes) fail(409, 'invite_unavailable', 'This invitation is no longer active.');
    return { ok: true };
  }
  missing();
}

const reject = () =>
  fail(403, 'invalid_invite', 'This invitation is invalid or no longer available.', 'inviteCode');

function authorization(db, input) {
  const { registrationMode } = readSite(db);
  if (registrationMode === 'closed') fail(403, 'registration_closed', 'Registration is closed.');
  if (registrationMode === 'open') return null;
  const code = typeof input.inviteCode === 'string' ? input.inviteCode.trim() : '';
  if (!code) fail(403, 'invite_required', 'An invitation code is required.', 'inviteCode');
  if (!/^[\w-]{32}$/.test(code)) reject();
  const invite = db
    .prepare('SELECT id FROM invites WHERE digest=? AND ' + active)
    .get(digest(code), new Date().toISOString());
  if (!invite) reject();
  return invite.id;
}

export async function register(db, input) {
  authorization(db, input);
  const account = credentials(input, true);
  const hash = await hashPassword(account.password);
  // Hash outside the lock. Recheck both policy and invitation while holding the write lock.
  return transaction(db, () => {
    const invite = authorization(db, input);
    if (
      db
        .prepare('SELECT 1 FROM users WHERE name_key=? OR email=?')
        .get(keyOf(account.username), account.email)
    ) {
      fail(409, 'identity_taken', 'Username or email is already registered.');
    }
    const id = insertUser(db, account, hash, 'member');
    if (invite) {
      const now = new Date().toISOString();
      const result = db
        .prepare('UPDATE invites SET used_at=?,used_by=? WHERE id=? AND ' + active)
        .run(now, id, invite, now);
      if (!result.changes) reject();
    }
    return id;
  });
}
