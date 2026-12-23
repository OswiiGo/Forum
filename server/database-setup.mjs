import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { databaseConfig, openExternal, openExternalAsync } from './database.mjs';
import { initialize, installed, openDatabase } from './db.mjs';
import { ApiError, fail } from './security.mjs';

const invalid = () => fail(400, 'invalid_database', 'Check the database settings and TLS mode.');
const occupied = () => fail(409, 'database_in_use', 'Choose an empty database dedicated to this forum.');
const unavailable = () =>
  fail(503, 'database_unavailable', 'The forum database is unavailable. Check the connection and try again.');
const already = () => fail(409, 'already_installed', 'The forum has already been set up.');
const corrupt = () => {
  throw Error(
    'Database settings do not match this installation. Restore the matching database and data directory.',
  );
};
const fields = ['engine', 'host', 'port', 'username', 'password', 'database', 'ssl'];
const stat = (path) => lstatSync(path, { throwIfNoEntry: false });
const identity = (db) =>
  db.prepare('SELECT f.installation_id FROM forum_installation f JOIN forum_license l ON f.id=l.id AND f.installation_id=l.installation_id WHERE f.id=1').get()?.installation_id;

function fromSettings(input, env) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();
  const { engine, username, password, database, host, port, ssl = 'verify-full' } = input;
  if (engine === 'sqlite' && Object.keys(input).length === 1) return null;
  if (
    !['postgresql', 'mysql'].includes(engine) ||
    Object.keys(input).some((k) => !fields.includes(k)) ||
    ![host, username, password, database].every(
      (s) => typeof s === 'string' && s.length && !/[\x00-\x1f\x7f]/.test(s),
    ) ||
    username.length > 256 ||
    password.length > 1024 ||
    host.length > 253 ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !['verify-full', 'disable'].includes(ssl) ||
    (!isIP(host) && !/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/i.test(host)) ||
    !/^[\w.-]{1,63}$/.test(database) ||
    ['.', '..'].includes(database)
  )
    invalid();
  try {
    const address = isIP(host) === 6 ? '[' + host + ']' : host;
    const uri =
      engine +
      '://' +
      encodeURIComponent(username) +
      ':' +
      encodeURIComponent(password) +
      '@' +
      address +
      ':' +
      port +
      '/' +
      database;
    // Reuse the same TLS policy and administrator-supplied trust roots as env configuration.
    return databaseConfig({ ...env, FORUM_DB: engine, DATABASE_URL: uri, DB_SSL: ssl });
  } catch {
    invalid();
  }
}

// Publish only complete files and never replace an existing installation's
// identity or credentials, even if two installers race in separate processes.
function publish(path, bytes) {
  const tmp = path + '.' + randomUUID();
  try {
    writeFileSync(tmp, bytes, { mode: 0o600, flag: 'wx', flush: true });
    linkSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}
function readPrivate(path) {
  const record = stat(path);
  if (!record?.isFile() || record.size > 32768 || (process.platform !== 'win32' && record.mode & 0o077))
    corrupt();
  return readFileSync(path);
}
function paths(dir) {
  return {
    id: join(dir, 'database.id'),
    key: join(dir, 'database.key'),
    enc: join(dir, 'database.enc'),
    sqlite: join(dir, 'forum.sqlite'),
  };
}

function persist(files, db, settings) {
  const id = identity(db);
  if (!id) corrupt();
  const engine = db.engine || 'sqlite';
  const record = Buffer.from(JSON.stringify({ version: 1, engine, id, wizard: !!settings }));
  if (settings) {
    const key = randomBytes(32);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(record);
    const body = Buffer.concat([cipher.update(JSON.stringify(settings)), cipher.final()]);
    publish(files.key, key);
    publish(files.enc, Buffer.concat([iv, cipher.getAuthTag(), body]));
  }
  publish(files.id, record);
  return id;
}

function source(files, env) {
  const configured = databaseConfig(env);
  const sqlite = stat(files.sqlite);
  if (sqlite && !sqlite.isFile()) corrupt();
  if (!stat(files.id)) {
    if (stat(files.key) || stat(files.enc)) corrupt();
    if (configured && sqlite?.size) corrupt();
    return { config: configured };
  }
  try {
    const record = readPrivate(files.id);
    const { version, engine, id, wizard } = JSON.parse(record.toString());
    if (version !== 1 || typeof wizard !== 'boolean' || typeof id !== 'string' || !/^[a-f\d-]{36}$/i.test(id))
      corrupt();
    let config = configured;
    if (wizard) {
      if (configured || engine === 'sqlite') corrupt();
      const bytes = readPrivate(files.enc);
      const decipher = createDecipheriv('aes-256-gcm', readPrivate(files.key), bytes.subarray(0, 12));
      decipher.setAAD(record);
      decipher.setAuthTag(bytes.subarray(12, 28));
      const payload = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
      config = fromSettings(JSON.parse(payload.toString()), env);
    } else if (stat(files.key) || stat(files.enc)) corrupt();
    if ((config?.engine || 'sqlite') !== engine || (!config && !sqlite?.size)) corrupt();
    return { config, expected: id };
  } catch {
    corrupt();
  }
}

function close(db) {
  try {
    db?.close();
  } catch {
    /* A disconnected database may already be closed. */
  }
}
function report(error) {
  if (error instanceof ApiError) throw error;
  if (['DB_BUSY', 'DB_OCCUPIED', 'DB_UNKNOWN', 'DB_INCOMPLETE'].includes(error.code)) occupied();
  unavailable();
}

export function openReader(dir, env = {}) {
  const files = paths(dir);
  const { config, expected } = source(files, env);
  if (!expected) corrupt();
  if (config) return openExternal({ ...config, mode: 'reader', expected });
  const db = new DatabaseSync(files.sqlite, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000; PRAGMA query_only=ON');
    if (identity(db) !== expected) corrupt();
    Object.defineProperty(db, 'readOnly', { value: true });
    return db;
  } catch (e) {
    close(db);
    throw e;
  }
}

export function openManagedDatabase(dir, env = {}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const files = paths(dir);
  let { config, expected } = source(files, env);
  // Before setup, use a transient SQLite handle so selecting an external
  // engine never leaves a second, empty forum database on disk.
  const pending = !config && !stat(files.sqlite);
  let current = pending
    ? new DatabaseSync(':memory:')
    : config
      ? openExternal({ ...config, expected })
      : openDatabase(dir, {}, expected);
  try {
    // Existing installations from before database.id acquire a binding once.
    if (!expected && installed(current)) expected = persist(files, current);
  } catch (e) {
    close(current);
    throw e;
  }
  let stopped = false,
    installing = false,
    connecting,
    retryAfter = 0,
    failures = 0;
  const disconnected = () => (current.engine ? current.closed : !current.isOpen);
  function selection(settings) {
    if (stopped || disconnected()) unavailable();
    if (expected || installing || installed(current)) already();
    if (config) {
      if (
        settings !== undefined &&
        !(settings?.engine === config.engine && Object.keys(settings).length === 1)
      )
        invalid();
      return config;
    }
    return settings === undefined ? null : fromSettings(settings, env);
  }
  async function testConnection(settings) {
    const selected = selection(settings);
    let probe;
    try {
      if (selected && !config) probe = await openExternalAsync({ ...selected, mode: 'probe' });
      else current.prepare('SELECT 1').get();
      if (installing || expected) already();
      return { ok: true, database: selected?.engine || 'sqlite' };
    } catch (e) {
      report(e);
    } finally {
      close(probe);
    }
  }
  async function install(settings, site, admin, hash) {
    const selected = selection(settings);
    const wizard = selected && !config;
    installing = true;
    let target;
    try {
      target = wizard
        ? await openExternalAsync({ ...selected, mode: 'fresh' })
        : pending
          ? openDatabase(dir)
          : current;
      if (stopped) unavailable();
      if (stat(files.id) || stat(files.enc) || stat(files.key)) already();
      const id = initialize(target, site, admin, hash, (db) => {
        // Save the binding before COMMIT. If the commit result is uncertain,
        // startup must verify this exact ID rather than opening another wizard.
        expected = persist(files, db, wizard ? settings : null);
      });
      if (!id) already();
      if (target !== current) {
        close(current);
        current = target;
      }
      config = selected;
      return id;
    } catch (e) {
      if (target !== current) close(target);
      if (expected || stat(files.enc) || stat(files.key)) {
        stopped = true;
        close(current);
      }
      report(e);
    } finally {
      installing = false;
    }
  }
  async function reconnect() {
    let replacement;
    try {
      const saved = source(files, env);
      if (!saved.config || !expected || saved.expected !== expected) unavailable();
      replacement = await openExternalAsync({ ...saved.config, expected });
      if (stopped || !replacement.installed) unavailable();
      close(current);
      current = replacement;
      failures = retryAfter = 0;
    } catch {
      close(replacement);
      retryAfter = Date.now() + Math.min(30000, 500 * 2 ** Math.min(6, failures++));
      unavailable();
    }
  }
  async function ensureReady() {
    if (stopped) unavailable();
    if (!disconnected()) return;
    if (!config || Date.now() < retryAfter) unavailable();
    connecting ??= reconnect().finally(() => {
      connecting = undefined;
    });
    await connecting;
  }

  const managed = {
    get databaseLocked() {
      return !!config || !!expected;
    },
    get installed() {
      return installed(current);
    },
    get closed() {
      return stopped || disconnected();
    },
    close() {
      stopped = true;
      close(current);
    },
    testConnection,
    install,
    ensureReady,
  };
  return new Proxy(managed, {
    get(target, key) {
      if (Object.hasOwn(target, key)) return target[key];
      const value = current[key];
      return typeof value === 'function' ? value.bind(current) : value;
    },
  });
}
