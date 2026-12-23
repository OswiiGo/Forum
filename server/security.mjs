import { membership } from './membership.mjs';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { isIP } from 'node:net';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { transaction } from './db.mjs';

export class ApiError extends Error {
  constructor(status, code, message, field) {
    super(message);
    this.status = status;
    this.body = { error: code, message, field };
  }
}

export function fail(...args) {
  throw new ApiError(...args);
}
export const invalid = (field) => fail(400, 'invalid_input', 'Check the value for ' + field + '.', field);
export const missing = () => fail(404, 'not_found', 'Resource not found.');
export const deny = () => fail(403, 'forbidden', 'You do not have permission to do that.');
export function requireUser(user) {
  if (!user) fail(401, 'unauthorized', 'Please sign in.');
}
export function requireAdmin(user) {
  requireUser(user);
  if (user.role !== 'admin') deny();
}

export function text(value, field, min, max, multiline = false) {
  if (typeof value !== 'string') invalid(field);
  const trimmed = value.trim().normalize('NFC');
  if (
    trimmed.length < min ||
    trimmed.length > max ||
    /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(trimmed) ||
    (!multiline && /[\r\n\t\u2028\u2029]/.test(trimmed))
  )
    invalid(field);
  return trimmed;
}
export function bool(value, field) {
  if (typeof value !== 'boolean') invalid(field);
  return value;
}
export function choice(value, field, options) {
  if (!options.includes(value)) invalid(field);
  return value;
}
export function idOf(value, field = 'id') {
  if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) invalid(field);
  return Number(value);
}
export function credentials(input, create = false) {
  const email = text(input.email, 'email', 5, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) invalid('email');
  const { password } = input;
  if (
    typeof password !== 'string' ||
    password.length < (create ? 10 : 1) ||
    password.length > 128 ||
    (create && !password.trim())
  )
    invalid('password');
  const username = create ? text(input.username, 'username', 2, 32) : null;
  return { username, email, password };
}

const randomToken = () => randomBytes(32).toString('hex');
const digest = (token) => createHash('sha256').update(token).digest('hex');
const derive = promisify(scrypt);
let hashing = 0;
export async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  if (hashing >= 4) fail(429, 'rate_limited', 'Try again later.');
  hashing++;
  try {
    const key = await derive(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
    return salt + ':' + key.toString('hex');
  } finally {
    hashing--;
  }
}
export async function matches(password, stored) {
  const computed = await hashPassword(password, stored?.split(':')[0]);
  return (
    !!stored &&
    stored.length === computed.length &&
    timingSafeEqual(Buffer.from(stored), Buffer.from(computed))
  );
}

const localNames = ['127.0.0.1', '::1', '[::1]', 'localhost'];
export function configureAccess(env, dir, isInstalled) {
  const host = env.HOST || '127.0.0.1';
  const origin = env.PUBLIC_ORIGIN ? new URL(env.PUBLIC_ORIGIN) : null;
  if (
    origin &&
    (!['https:', 'http:'].includes(origin.protocol) ||
      origin.pathname !== '/' ||
      origin.username ||
      origin.password ||
      origin.search ||
      origin.hash)
  )
    throw new Error('PUBLIC_ORIGIN must specify only scheme, hostname and optional port.');
  const secure = origin?.protocol === 'https:';
  const external = !!origin || !localNames.includes(host);
  const file = join(dir, 'setup-token');
  let setupToken = null;
  if (!isInstalled && (external || env.SETUP_TOKEN)) {
    if (env.SETUP_TOKEN) {
      if (env.SETUP_TOKEN.length < 16) throw new Error('SETUP_TOKEN must have at least 16 characters.');
      setupToken = env.SETUP_TOKEN;
    } else {
      try {
        writeFileSync(file, randomToken() + '\n', { flag: 'wx', mode: 0o600 });
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
      setupToken = readFileSync(file, 'utf8').trim();
      if (setupToken.length < 16) throw new Error('Invalid setup-token file.');
    }
  }
  return {
    host,
    secure,
    external,
    get requiresToken() {
      return !!setupToken;
    },
    checkToken(value) {
      if (
        setupToken &&
        (typeof value !== 'string' ||
          !timingSafeEqual(Buffer.from(digest(value)), Buffer.from(digest(setupToken))))
      ) {
        fail(403, 'invalid_token', 'Check the setup token.', 'token');
      }
    },
    finishSetup() {
      setupToken = null;
      try {
        rmSync(file, { force: true });
      } catch {
        console.warn('Delete the expired setup-token file manually.');
      }
    },
    checkOrigin(req) {
      let candidate;
      const reject = () => fail(403, 'invalid_origin', 'Use the configured forum origin.');
      if (origin) candidate = origin.origin;
      else {
        const rawHost = req.headers.host;
        if (!rawHost || !/^[a-zA-Z\d.:[\]-]+$/.test(rawHost)) reject();
        let url;
        try {
          url = new URL('http://' + rawHost);
        } catch {
          reject();
        }
        if (!external && !localNames.includes(url.hostname)) reject();
        candidate = url.origin;
      }
      if (
        req.headers.origin !== candidate ||
        (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site']))
      )
        reject();
    },
  };
}

const ttl = 14 * 24 * 3600;
function sessionCookie(secure) {
  return secure ? '__Host-oswiigo_session' : 'oswiigo_session';
}
export function sessionDigest(req, secure) {
  const prefix = sessionCookie(secure) + '=';
  const token = (req.headers.cookie || '')
    .split(';')
    .map((s) => s.trim())
    .find((s) => s.startsWith(prefix))
    ?.slice(prefix.length);
  return token && /^[a-f\d]{64}$/.test(token) ? digest(token) : null;
}
export function getUser(db, req, secure) {
  return userByDigest(db, sessionDigest(req, secure));
}
export function userByDigest(db, key) {
  if (!key) return null;
  const user = db
    .prepare(
      `SELECT u.id, u.name, u.role FROM users u JOIN sessions s ON u.id=s.user_id
    WHERE s.digest=? AND s.expires_at>? AND u.banned=0`,
    )
    .get(key, Date.now());
  return user ? { ...user, membership: membership(db, user.id) } : null;
}
export function session(db, req, res, secure, userId) {
  const previous = sessionDigest(req, secure);
  const token = userId ? randomToken() : '';
  transaction(db, () => {
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
    if (previous) db.prepare('DELETE FROM sessions WHERE digest = ?').run(previous);
    if (userId) {
      db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(token), userId, Date.now() + ttl * 1000);
      db.prepare(
        `DELETE FROM sessions WHERE user_id=? AND digest IN (
        SELECT digest FROM sessions WHERE user_id=? ORDER BY expires_at DESC LIMIT -1 OFFSET 12
      )`,
      ).run(userId, userId);
    }
  });
  res.setHeader(
    'Set-Cookie',
    sessionCookie(secure) +
      '=' +
      token +
      '; HttpOnly; SameSite=Lax; Path=/; Max-Age=' +
      (userId ? ttl : 0) +
      (secure ? '; Secure' : ''),
  );
}

// A reverse proxy must replace X-Real-IP. Never trust a client-supplied forwarding chain.
function address(raw) {
  if (typeof raw !== 'string' || !isIP(raw) || raw.includes('%')) return null;
  if (isIP(raw) === 4) return raw;
  const ip = new URL('http://[' + raw + ']').hostname.slice(1, -1);
  const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(ip);
  if (!mapped) return ip;
  const [a, b] = mapped.slice(1).map((part) => parseInt(part, 16));
  return [a >> 8, a & 255, b >> 8, b & 255].join('.');
}

export function clientIp(req, env = {}) {
  const peer = address(req.socket?.remoteAddress);
  if (peer && peer === address(env.TRUST_PROXY_IP)) {
    return address(req.headers['x-real-ip']) || peer;
  }
  return peer || 'unknown';
}

export function limiter() {
  const buckets = new Map();
  return (key, limit, ms = 60_000) => {
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || bucket.until <= now) {
      if (buckets.size >= 10000) {
        for (const [k, v] of buckets) if (v.until <= now) buckets.delete(k);
        if (buckets.size >= 10000) fail(429, 'rate_limited', 'Try again later.');
      }
      bucket = { until: now + ms, count: 0 };
      buckets.set(key, bucket);
    }
    if (++bucket.count > limit) fail(429, 'rate_limited', 'Try again later.');
  };
}

export async function readJson(req, limit = 128 * 1024) {
  if (Number(req.headers['content-length']) > limit) fail(413, 'too_large', 'Request is too large.');
  if (req.method === 'DELETE' && !req.headers['transfer-encoding'] && !Number(req.headers['content-length']))
    return {};
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    fail(415, 'invalid_json', 'Expected application/json.');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if ((size += chunk.length) > limit) fail(413, 'too_large', 'Request is too large.');
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {}
  if (!body || Array.isArray(body) || typeof body !== 'object')
    fail(400, 'invalid_json', 'Expected a JSON object.');
  return body;
}
