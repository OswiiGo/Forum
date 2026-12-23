import { Worker } from 'node:worker_threads';
import { ApiError } from './security.mjs';

// Workers are started only on demand, with one read session each. The writer
// retains the installation lock. A worker never receives a raw session cookie
// or an instruction to execute caller-provided SQL.
export function createReadPool(env, external) {
  const count = Number(env.FORUM_READ_WORKERS || (external ? 4 : 2));
  if (!Number.isInteger(count) || count < 0 || count > 8)
    throw Error('FORUM_READ_WORKERS must be an integer from 0 to 8.');
  if (!count) return null;
  const workerData = {};
  for (const key of [
    'DATA_DIR',
    'FORUM_DB',
    'DATABASE_URL',
    'DB_SSL',
    'DB_SSL_CA_FILE',
    'DB_MYSQL_PUBLIC_KEY_FILE',
  ]) {
    if (env[key]) workerData[key] = env[key];
  }
  const pool = new Set(),
    waiting = [];
  let closed = false,
    blocked = 0;
  const busy = () => new ApiError(503, 'server_busy', 'The forum is busy. Try again shortly.');
  const unavailable = () => new ApiError(503, 'database_unavailable', 'Database temporarily unavailable.');
  function stop(slot) {
    if (!pool.delete(slot)) return;
    clearTimeout(slot.timer);
    void slot.thread.terminate();
  }
  function failed(slot) {
    if (!pool.has(slot)) return;
    const task = slot.task;
    stop(slot);
    // Retry only an idempotent read, once, in a new snapshot. Back off if
    // the replacement is unavailable instead of spawning workers indefinitely.
    if (task && !closed && !task.retried && Date.now() < task.deadline) {
      task.retried = true;
      waiting.unshift(task);
    } else {
      task?.reject(unavailable());
      blocked = Date.now() + 1000;
      for (const item of waiting.splice(0)) item.reject(unavailable());
    }
    dispatch();
  }
  function spawn() {
    const thread = new Worker(new URL('./read-worker.mjs', import.meta.url), {
      workerData,
      env: {},
      execArgv: [],
    });
    const slot = { thread, task: null };
    pool.add(slot);
    thread.on('message', (response) => {
      if (!pool.has(slot)) return;
      if (response.failed) return failed(slot);
      clearTimeout(slot.timer);
      slot.task.resolve(response);
      slot.task = null;
      dispatch();
    });
    thread.on('error', () => failed(slot));
    thread.on('exit', () => failed(slot));
    thread.unref();
    return slot;
  }
  function dispatch() {
    while (waiting.length && !closed) {
      if (waiting[0].deadline <= Date.now()) {
        waiting.shift().reject(busy());
        continue;
      }
      let slot = [...pool].find((candidate) => !candidate.task);
      if (!slot) {
        if (pool.size >= count) return;
        if (Date.now() < blocked) {
          waiting.shift().reject(unavailable());
          continue;
        }
        try {
          slot = spawn();
        } catch {
          waiting.shift().reject(unavailable());
          blocked = Date.now() + 1000;
          continue;
        }
      }
      const task = waiting.shift();
      slot.task = task;
      slot.timer = setTimeout(() => failed(slot), Math.max(1, task.deadline - Date.now())).unref();
      slot.thread.postMessage(task.request);
    }
  }
  return {
    read(request) {
      if (closed || waiting.length >= 128) throw busy();
      return new Promise((resolve, reject) => {
        waiting.push({ request, resolve, reject, deadline: Date.now() + 10000 });
        dispatch();
      });
    },
    close() {
      closed = true;
      for (const item of waiting.splice(0)) item.reject(unavailable());
      for (const slot of pool) {
        if (slot.task) {
          slot.task.reject(unavailable());
          stop(slot);
        } else {
          pool.delete(slot);
          slot.thread.postMessage(null);
          const timer = setTimeout(() => void slot.thread.terminate(), 2500).unref();
          slot.thread.once('exit', () => clearTimeout(timer));
        }
      }
    },
  };
}
