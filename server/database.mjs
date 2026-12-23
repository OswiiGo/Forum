import { isIP } from 'node:net';
import { readFileSync } from 'node:fs';
import { Worker, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';

export function databaseConfig(env) {
  const engine = (env.FORUM_DB || 'sqlite').toLowerCase();
  if (engine === 'sqlite') return null;
  if (!['postgresql', 'mysql'].includes(engine))
    throw new Error('FORUM_DB must be sqlite, postgresql or mysql.');
  try {
    const uri = new URL(env.DATABASE_URL);
    const valid = engine === 'postgresql' ? ['postgresql:', 'postgres:'] : ['mysql:'];
    const database = decodeURIComponent(uri.pathname.slice(1));
    const host = uri.hostname.replace(/^\[|\]$/g, '');
    const user = decodeURIComponent(uri.username);
    const password = decodeURIComponent(uri.password);
    if (
      !valid.includes(uri.protocol) ||
      uri.hash ||
      uri.search ||
      !host ||
      !user ||
      !password ||
      !/^[\w.-]{1,63}$/.test(database) ||
      /^(?:information_schema|mysql|sys|performance_schema|template[01]|postgres)$/i.test(database) ||
      /[\x00-\x1f]/.test(user + password) ||
      /[\/\\%]/.test(host) ||
      uri.port === '0'
    )
      throw Error();
    const mode = env.DB_SSL || 'verify-full';
    if (!['verify-full', 'disable'].includes(mode)) throw Error();
    const local = ['127.0.0.1', 'localhost', '::1'].includes(host);
    if (mode === 'verify-full' && engine === 'mysql' && isIP(host)) throw Error();
    if (mode === 'disable' && (!local || env.DB_SSL_CA_FILE)) throw Error();
    const pinned =
      engine === 'mysql' && mode === 'disable' && env.DB_MYSQL_PUBLIC_KEY_FILE
        ? { serverPublicKey: readFileSync(env.DB_MYSQL_PUBLIC_KEY_FILE, 'utf8') }
        : {};
    const ca = env.DB_SSL_CA_FILE ? readFileSync(env.DB_SSL_CA_FILE, 'utf8') : undefined;
    const ssl = mode === 'disable' ? false : { rejectUnauthorized: true, ...(ca ? { ca } : {}) };
    return {
      engine,
      options: {
        host,
        port: Number(uri.port || (engine === 'mysql' ? 3306 : 5432)),
        database,
        user,
        password,
        ssl,
        ...pinned,
      },
    };
  } catch {
    // A URL parser or TLS loader error can include credentials or a local path.
    throw new Error(
      'Check DATABASE_URL, DB_SSL and certificate settings for the selected FORUM_DB. Use a dedicated database.',
    );
  }
}

// The forum's existing synchronous SQL calls must all share one dedicated
// session, including every statement between BEGIN and COMMIT/ROLLBACK.
// Use the port for variable-length results, the shared integer only for wakeups.
function session(config) {
  const { port1, port2 } = new MessageChannel();
  const signal = new Int32Array(new SharedArrayBuffer(8));
  const worker = new Worker(new URL('./database-worker.mjs', import.meta.url), {
    workerData: { config, port: port2, signal },
    transferList: [port2],
    env: {},
    execArgv: [],
  });
  let closed = false;
  function detach() {
    if (closed) return;
    closed = true;
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
    port1.close();
    void worker.terminate();
  }
  worker.on('error', detach);
  worker.on('exit', detach);
  port1.unref();
  function request(method, sql, params) {
    if (closed) throw new Error('Database session closed. Restart the forum.');
    Atomics.store(signal, 0, 0);
    port1.postMessage({ method, sql, params });
  }
  function result(timedOut) {
    const response = !timedOut && receiveMessageOnPort(port1)?.message;
    if (!response) {
      // Destroy the socket on timeout. Never retry writes or let a late reply
      // be consumed as the result of a different query.
      detach();
      throw new Error('Database operation timed out. Check the server and restart the forum.');
    }
    if (response.fatal) detach();
    if (response.error) throw Object.assign(new Error(response.error), { code: response.code });
    return response.result;
  }
  function exchange(method, sql, params) {
    request(method, sql, params);
    return result(Atomics.wait(signal, 0, 0, method === 'close' ? 2000 : 10000) === 'timed-out');
  }
  const db = {
    engine: config.engine,
    readOnly: config.mode === 'reader',
    get closed() {
      return closed || !!Atomics.load(signal, 1);
    },
    exec(sql) {
      return exchange('exec', sql, []);
    },
    prepare(sql) {
      return {
        get: (...params) => exchange('get', sql, params),
        all: (...params) => exchange('all', sql, params),
        run: (...params) => exchange('run', sql, params),
      };
    },
    close() {
      if (!closed) {
        try {
          exchange('close');
        } finally {
          detach();
        }
      }
    },
  };
  request('open');
  function ready(outcome) {
    db.installed = result(outcome === 'timed-out');
    worker.unref();
    return db;
  }
  return { ready, signal };
}

export function openExternal(config) {
  const { ready, signal } = session(config);
  return ready(Atomics.wait(signal, 0, 0, 20000));
}

// Installer probes, new connections and reconnects should never tie up the
// HTTP event loop waiting for a remote TLS handshake or schema bootstrap.
export async function openExternalAsync(config) {
  const { ready, signal } = session(config);
  return ready(await Atomics.waitAsync(signal, 0, 0, 20000).value);
}
