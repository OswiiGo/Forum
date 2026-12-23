import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { databaseConfig } from '../server/database.mjs';
import { openManagedDatabase, openReader } from '../server/database-setup.mjs';
import { openDatabase, initialize, installed } from '../server/db.mjs';
import { createForum } from '../server/index.mjs';

const site = { name: 'Forum', description: '', theme: 'forest', language: 'en', registrationOpen: true };
const owner = { username: 'Owner', email: 'admin@example.test' };
function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'forum-wizard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function checkSnapshot(dir, env, db) {
  const reader = openReader(dir, env);
  const name = () => reader.prepare('SELECT name FROM site WHERE id=1').get().name;
  try {
    assert.equal(reader.readOnly, true);
    assert.equal(installed(reader), true);
    reader.exec('BEGIN');
    assert.equal(name(), 'Forum');
    db.prepare('UPDATE site SET name=? WHERE id=1').run('Changed');
    assert.equal(name(), 'Forum');
    reader.exec('COMMIT');
    assert.equal(name(), 'Changed');
    reader.exec('BEGIN');
    assert.throws(() => reader.prepare("UPDATE site SET name='Rejected' WHERE id=1").run());
    reader.exec('ROLLBACK');
    assert.equal(name(), 'Changed');
  } finally {
    reader.close();
  }
}
test('setup selects SQLite only on commit and a local reader keeps a consistent read-only snapshot', async (t) => {
  const dir = directory(t);
  const db = openManagedDatabase(dir);
  try {
    assert.equal(db.databaseLocked, false);
    assert.equal(db.installed, false);
    assert.throws(() => openReader(dir));
    assert.deepEqual(await db.testConnection({ engine: 'sqlite' }), { ok: true, database: 'sqlite' });
    assert(!existsSync(join(dir, 'forum.sqlite')));
    const input = {
      engine: 'postgresql',
      host: 'remote.invalid',
      port: 5432,
      username: 'admin',
      password: randomUUID(),
      database: 'forum',
      ssl: 'disable',
    };
    for (const bad of [
      null,
      'mysql',
      {},
      [],
      input,
      { engine: 'sqlite', database: 'foo' },
      { ...input, host: 'localhost', port: 0 },
      { ...input, host: '127.0.0.1', database: 'postgres' },
      { ...input, host: 'localhost', DB_SSL_CA_FILE: 'nope' },
      { ...input, host: 'localhost/socket', ssl: 'verify-full' },
    ]) {
      await assert.rejects(
        db.testConnection(bad),
        (e) => e.status === 400 && e.body.error === 'invalid_database' && !e.message.includes(input.password),
      );
    }
    assert.equal(await db.install(undefined, site, owner, randomUUID()), 1);
    assert.equal(db.databaseLocked, true);
    await assert.rejects(db.install(undefined, site, owner, randomUUID()), { status: 409 });
    await assert.rejects(db.testConnection({ engine: 'sqlite' }), { status: 409 });
    checkSnapshot(dir, {}, db);
  } finally {
    db.close();
  }
  const reopened = openManagedDatabase(dir);
  assert.equal(reopened.prepare('SELECT name FROM site').get().name, 'Changed');
  reopened.close();
  rmSync(join(dir, 'forum.sqlite'));
  assert.throws(() => openManagedDatabase(dir), /installation/);
  assert(!existsSync(join(dir, 'forum.sqlite')));
});

test('an existing SQLite installation is pinned to its original identity on restart', (t) => {
  const dir = directory(t);
  const legacy = openDatabase(dir);
  initialize(legacy, site, owner, randomUUID());
  legacy.close();
  const db = openManagedDatabase(dir);
  assert.equal(db.installed, true);
  assert.equal(db.databaseLocked, true);
  db.prepare('UPDATE forum_installation SET installation_id=? WHERE id=1').run(randomUUID());
  db.close();
  assert.throws(() => openManagedDatabase(dir), /installation/);
  assert.throws(() => openReader(dir), /installation/);
});

test('opening an unrelated or newer SQLite database never initializes or rewrites the data', (t) => {
  for (const [marker, version] of [
    [0, 0],
    [0, 1],
    [1001, 1],
    [0x4f574746, 999],
  ]) {
    const dir = directory(t);
    const file = join(dir, 'forum.sqlite');
    const db = new DatabaseSync(file);
    db.exec('PRAGMA application_id = ' + marker + '; PRAGMA user_version = ' + version);
    db.exec("CREATE TABLE notes(line TEXT); INSERT INTO notes VALUES('Preserve this row')");
    db.close();
    const before = readFileSync(file);
    assert.throws(() => openDatabase(dir), /Unrecognized database|newer version/);
    assert.deepEqual(readFileSync(file), before);
    assert.equal(existsSync(join(dir, 'database.id')), false);
  }
});

async function wizard(t, env) {
  const app = createForum({ env });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  async function stop() {
    if (app.server.listening) await new Promise((resolve) => app.server.close(resolve));
  }
  t.after(stop);
  async function request(path, body, status = 200) {
    const response = await fetch(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, path + ' ' + (data.error || ''));
    return data;
  }
  return { db: app.db, request, stop };
}

test('the connection probe enforces the same setup token as installation and stays private after setup', async (t) => {
  const dir = directory(t);
  const token = randomUUID();
  const { request } = await wizard(t, { DATA_DIR: dir, SETUP_TOKEN: token });
  const database = { engine: 'sqlite' };
  assert.equal((await request('setup/database', { database }, 403)).error, 'invalid_token');
  assert.equal((await request('setup/database', { token, database }, 200)).database, 'sqlite');
  assert(!existsSync(join(dir, 'forum.sqlite')));
  await request('setup', { ...site, ...owner, password: randomUUID(), token, database });
  assert.equal((await request('setup/database', { database, token }, 409)).error, 'already_installed');
});

async function connectControl(engine, options) {
  if (engine === 'mysql') {
    const { createConnection } = await import('mysql2/promise');
    const db = await createConnection(options);
    return { query: async (sql, args) => (await db.query(sql, args))[0], end: () => db.end() };
  }
  const { Client } = await import('pg');
  const db = new Client(options);
  await db.connect();
  return { query: async (sql, args) => (await db.query(sql, args)).rows, end: () => db.end() };
}

// Separate disposable databases prevent conflicts with the parallel server
// tests in databases.test.mjs. Only terminate the connection this test opened.
for (const engine of ['postgresql', 'mysql']) {
  const url = process.env['FORUM_SETUP_TEST_' + engine.toUpperCase() + '_URL'];
  test(
    engine + ' real installer: empty probe, encrypted storage, snapshots, session loss and identity checks',
    { skip: !url && 'Set a second disposable FORUM_SETUP_TEST_' + engine.toUpperCase() + '_URL' },
    async (t) => {
      const pg = engine === 'postgresql';
      const dir = directory(t);
      const token = randomUUID();
      const env = {
        DATA_DIR: dir,
        SETUP_TOKEN: token,
        DB_SSL: process.env.FORUM_TEST_DB_SSL || 'verify-full',
        DB_SSL_CA_FILE: process.env.FORUM_TEST_DB_CA,
        DB_MYSQL_PUBLIC_KEY_FILE: process.env.FORUM_TEST_MYSQL_PUBLIC_KEY_FILE,
      };
      const { options } = databaseConfig({ ...env, FORUM_DB: engine, DATABASE_URL: url });
      assert.match(options.database, /^oswiigo_test_[a-f0-9]{10,32}$/);
      const database = {
        engine,
        host: options.host,
        port: options.port,
        username: options.user,
        password: options.password,
        database: options.database,
        ssl: env.DB_SSL,
      };
      const control = await connectControl(engine, options);
      t.after(() => control.end());
      const tables = () =>
        control.query(
          pg
            ? "SELECT table_name FROM information_schema.tables WHERE table_schema='public'"
            : 'SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE()',
        );
      assert.equal((await tables()).length, 0, 'An empty test database is required');
      const app = await wizard(t, env);
      const setup = await app.request('state');
      assert.equal(setup.databaseLocked, false);
      const probe = await app.request('setup/database', { token, database });
      assert.deepEqual(probe, { ok: true, database: engine });
      assert.equal((await tables()).length, 0);
      assert(!existsSync(join(dir, 'database.enc')));
      const result = await app.request('setup', {
        ...site,
        ...owner,
        password: randomUUID(),
        token,
        database,
      });
      assert.equal(result.user.role, 'admin');
      assert.equal(app.db.engine, engine);
      assert(!JSON.stringify(result).includes(options.password));
      assert(!existsSync(join(dir, 'forum.sqlite')));
      for (const name of ['database.key', 'database.enc', 'database.id']) {
        const path = join(dir, name);
        if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600);
        assert(!readFileSync(path).includes(Buffer.from(options.password)));
      }
      const otherDir = directory(t);
      const other = openManagedDatabase(otherDir, env);
      try {
        await assert.rejects(other.testConnection(database), { status: 409 });
        await assert.rejects(other.install(database, site, owner, randomUUID()), { status: 409 });
        assert(!existsSync(join(otherDir, 'database.enc')));
      } finally {
        other.close();
      }
      checkSnapshot(dir, env, app.db);
      await app.stop();
      const restart = openManagedDatabase(dir, env);
      try {
        assert.equal(restart.databaseLocked, true);
        assert.equal(restart.installed, true);
        const getName = () => restart.prepare('SELECT name FROM site WHERE id=1').get().name;
        const id = restart
          .prepare('SELECT installation_id FROM forum_installation WHERE id=1')
          .get().installation_id;
        async function disconnect() {
          const pid = restart
            .prepare(pg ? 'SELECT pg_backend_pid() AS pid' : 'SELECT CONNECTION_ID() AS pid')
            .get().pid;
          assert(Number.isSafeInteger(pid) && pid > 0);
          await control.query(pg ? 'SELECT pg_terminate_backend($1)' : 'KILL CONNECTION ?', [pid]);
          for (let i = 0; !restart.closed && i < 100; i++) await wait(10);
          assert(restart.closed);
        }
        restart.exec('BEGIN IMMEDIATE');
        restart.prepare('UPDATE site SET name=? WHERE id=1').run('Never committed');
        await disconnect();
        await Promise.all(Array.from({ length: 10 }, () => restart.ensureReady()));
        assert.equal(getName(), 'Changed');
        await disconnect();
        const replaceId = (value) =>
          control.query(
            'UPDATE forum_installation SET installation_id=' + (pg ? '$1' : '?') + ' WHERE id=1',
            [value],
          );
        await replaceId(randomUUID());
        try {
          await assert.rejects(restart.ensureReady(), { status: 503 });
          assert.throws(() => openManagedDatabase(dir, env));
          assert.throws(() => openReader(dir, env));
        } finally {
          await replaceId(id);
        }
        await wait(550);
        await restart.ensureReady();
        assert.equal(getName(), 'Changed');
      } finally {
        restart.close();
      }
      // The writer lock is now free. An HTTP installer must still reject
      // attaching this pre-existing forum using another data directory.
      const unbound = openManagedDatabase(otherDir, env);
      try {
        await assert.rejects(unbound.install(database, site, owner, randomUUID()), { status: 409 });
      } finally {
        unbound.close();
      }
      const ciphertext = readFileSync(join(dir, 'database.enc'));
      ciphertext[ciphertext.length - 1] ^= 1;
      writeFileSync(join(dir, 'database.enc'), ciphertext);
      assert.throws(() => openManagedDatabase(dir, env), /installation/);
      rmSync(join(dir, 'database.enc'));
      assert.throws(() => openManagedDatabase(dir, env), /installation/);
      assert(!existsSync(join(dir, 'forum.sqlite')));
    },
  );
}
