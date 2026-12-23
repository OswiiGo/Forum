import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createForum } from '../server/index.mjs';
import { testGuard } from './test-guard.mjs';

const owner = {
  name: '集市',
  username: '管理员',
  email: 'owner@example.test',
  language: 'zh',
  theme: 'plum',
  password: randomUUID(),
};
const member = { username: 'Learner', email: 'learner@example.test', password: randomUUID() };
const draft = { title: 'Building a small community', body: 'First post!', categoryId: 1 };

async function newWriter(app) {
  const writer = app.client();
  await writer.post('register', { username: 'Writer', email: 'writer@example.test', password: randomUUID() });
  return writer;
}

async function fixture(t, overrides = {}) {
  const base = mkdtempSync(join(tmpdir(), 'oswiigo-forum-http-'));
  const dir = join(base, 'data');
  const dist = join(base, 'dist');
  const env = { DATA_DIR: dir, ...overrides };
  const app = { dir, dist };
  async function start() {
    const { server, db } = createForum({
      authGuard: testGuard,
      env,
      dist,
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    Object.assign(app, { server, db, url: 'http://127.0.0.1:' + server.address().port });
  }
  async function stop() {
    if (!app.server?.listening) return;
    await new Promise((resolve) => app.server.close(resolve));
  }
  app.restart = async () => {
    await stop();
    await start();
  };
  app.client = () => {
    let cookie;
    const request = async (method, path, data, expected = 200, headers = {}) => {
      const response = await fetch(app.url + '/api/' + path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Origin: env.PUBLIC_ORIGIN || app.url,
          ...(cookie ? { Cookie: cookie } : {}),
          ...headers,
        },
        body: data === undefined ? undefined : JSON.stringify(data),
      });
      assert.match(response.headers.get('cache-control'), /no-store/);
      const result = await response.json();
      const context = method + ' ' + path + ' ' + response.status + ' ' + (result.error || '');
      if (Array.isArray(expected)) assert(expected.includes(response.status), context);
      else assert.equal(response.status, expected, context);
      const setCookie = response.headers.get('set-cookie');
      if (setCookie) {
        assert.match(setCookie, /HttpOnly/);
        assert.match(setCookie, /SameSite=Lax/);
        if (env.PUBLIC_ORIGIN?.startsWith('https://')) assert.match(setCookie, /^__Host-.*; Secure/);
        cookie = setCookie.split(';')[0];
      }
      return result;
    };
    return {
      get: (path, status) => request('GET', path, undefined, status),
      post: (path, data = {}, status, headers) => request('POST', path, data, status, headers),
      patch: (path, data, status) => request('PATCH', path, data, status),
      put: (path, data, status, headers) => request('PUT', path, data, status, headers),
      del: (path, status) => request('DELETE', path, undefined, status),
      get cookie() {
        return cookie;
      },
    };
  };
  t.after(async () => {
    await stop();
    rmSync(base, { recursive: true, force: true });
  });
  await start();
  return app;
}

const sampleImage = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

async function uploadFile(app, client, body = sampleImage, type = 'image/png', expected = 200) {
  const response = await fetch(app.url + '/api/media', {
    method: 'POST',
    body,
    headers: { 'Content-Type': type, Origin: app.url, ...(client?.cookie ? { Cookie: client.cookie } : {}) },
  });
  const result = await response.json();
  assert.equal(response.status, expected, result.error);
  return result.media;
}

export { fixture, owner, member, draft, newWriter, sampleImage, uploadFile };
