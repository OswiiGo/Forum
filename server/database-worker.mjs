import { workerData } from 'node:worker_threads';
import { bootstrap } from './database-schema.mjs';
import { compile, present } from './database-sql.mjs';

const {
  config: { engine, options, mode, expected },
  port,
  signal,
} = workerData;
const pg = engine === 'postgresql';
const readOnly = mode === 'reader' || mode === 'probe';
const cache = new Map();
let connection,
  failed = false,
  inTransaction = false,
  heartbeat;
const lost = () => {
  failed = true;
  Atomics.store(signal, 1, 1);
};
async function connect() {
  if (pg) {
    const { Client, types } = await import('pg');
    types.setTypeParser(20, (s) => {
      const n = Number(s);
      if (!Number.isSafeInteger(n)) throw Error('Integer out of range');
      return n;
    });
    connection = new Client({
      ...options,
      application_name: 'OsWiiGo Forum',
      connectionTimeoutMillis: 5000,
      keepAlive: true,
      statement_timeout: 7000,
      lock_timeout: 5000,
      idle_in_transaction_session_timeout: 15000,
      options: '-c search_path=public -c client_encoding=UTF8',
    });
    connection.on('error', lost);
    connection.on('end', lost);
    await connection.connect();
  } else {
    const mysql = await import('mysql2/promise');
    connection = await mysql.createConnection({
      ...options,
      ...(options.ssl ? { ssl: { ...options.ssl, verifyIdentity: true } } : {}),
      connectTimeout: 5000,
      enableKeepAlive: true,
      charset: 'utf8mb4_0900_bin',
      supportBigNumbers: true,
      maxPreparedStatements: 256,
      multipleStatements: false,
      flags: ['-LOCAL_FILES'],
    });
    connection.on('error', lost);
    connection.on('end', lost);
    await connection.query(
      "SET SESSION sql_mode='STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION,ONLY_FULL_GROUP_BY',SESSION innodb_lock_wait_timeout=5,SESSION MAX_EXECUTION_TIME=7000",
    );
  }
  if (readOnly) {
    await query(
      pg
        ? 'SET default_transaction_read_only=on'
        : 'SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY',
    );
  }
  const ready = await bootstrap(engine, query, { mode, expected });
  // Avoid MySQL idle expiry while an otherwise healthy forum is quiet.
  if (!pg && typeof ready === 'boolean') {
    heartbeat = setInterval(async () => {
      if (!inTransaction && !failed) {
        try {
          await connection.ping();
        } catch {
          lost();
        }
      }
    }, 60000);
    heartbeat.unref();
  }
  return ready;
}

async function query(sql, params = [], name) {
  if (pg) {
    const res = await connection.query({ text: sql, values: params, name });
    return { rows: res.rows, changes: res.rowCount };
  }
  const [result] = name ? await connection.execute(sql, params) : await connection.query(sql);
  if (Array.isArray(result)) return { rows: result, changes: result.length };
  return { rows: [], changes: result.affectedRows, insertId: result.insertId };
}

async function execute({ method, sql, params }) {
  if (method === 'open') return connect();
  if (method === 'close') {
    clearInterval(heartbeat);
    if (!failed) await connection.end();
    return;
  }
  if (failed) throw Error('Connection unavailable');
  if (method === 'exec') {
    if (readOnly) {
      if (sql === 'BEGIN' && !inTransaction) {
        await query(pg ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'START TRANSACTION READ ONLY');
        inTransaction = true;
        return;
      }
      if (sql !== 'COMMIT' && sql !== 'ROLLBACK') throw Error('Read-only database');
    }
    if (sql === 'BEGIN IMMEDIATE') {
      if (inTransaction) throw Error('Nested transaction');
      await query('BEGIN');
      inTransaction = true;
      return;
    }
    if (sql === 'COMMIT' || sql === 'ROLLBACK') {
      if (!inTransaction) throw Error('No transaction');
      await query(sql);
      inTransaction = false;
      return;
    }
    if (sql !== 'DELETE FROM site_logo') throw Error('Unsupported DDL');
    await query(sql);
    return;
  }
  if (readOnly && (method === 'run' || !/^\s*SELECT\b/i.test(sql))) throw Error('Read-only database');
  let compiled = cache.get(sql);
  if (!compiled) {
    compiled = compile(sql, pg);
    if (cache.size < 256) {
      compiled.name = 'forum_' + cache.size;
      cache.set(sql, compiled);
    }
  }
  let result = await query(
    compiled.sql,
    compiled.bind(params),
    compiled.name || (pg ? undefined : 'uncached'),
  );
  if (method === 'run')
    return {
      changes: result.changes,
      lastInsertRowid: compiled.generated ? (pg ? result.rows[0]?.id : result.insertId) : undefined,
    };
  if (compiled.selectInvite)
    result = await query(compiled.selectInvite, [result.insertId], 'invite_after_insert');
  if (method === 'get') return result.rows[0] && present(result.rows[0], pg);
  return result.rows.map((row) => present(row, pg));
}

const startup = {
  occupied: 'This database is already in use. Select an empty database.',
  busy: 'Another forum process holds this database. Run only one instance.',
  unknown: 'Unrecognized or newer database. Use a dedicated, empty database or restore a forum backup.',
  incomplete: 'The forum database is incomplete. Restore a consistent backup.',
};
port.on('message', async (request) => {
  let response;
  try {
    const result = await execute(request);
    response =
      request.method === 'open' && typeof result === 'string'
        ? { fatal: true, error: startup[result], code: 'DB_' + result.toUpperCase() }
        : { result };
  } catch (error) {
    // Only driver codes are safe to expose. Driver messages/stacks can contain
    // SQL, bound data, host names, local certificate paths or credentials.
    const code =
      typeof error.code === 'string' && /^[A-Z0-9_]{3,48}$/.test(error.code) ? error.code : 'DATABASE_ERROR';
    const fatal =
      failed ||
      error.fatal === true ||
      request.method === 'open' ||
      request.sql === 'ROLLBACK' ||
      /^(?:08|57P0|57014|ER_QUERY_TIMEOUT|PROTOCOL_|EPIPE|ETIMEDOUT|ECONN)/.test(code);
    response = {
      code,
      fatal,
      error:
        (fatal
          ? 'Database session failed. Check configuration and restart the forum.'
          : 'Database statement failed.') +
        ' (' +
        code +
        ')',
    };
  }
  port.postMessage(response);
  Atomics.store(signal, 0, 1);
  Atomics.notify(signal, 0);
});
