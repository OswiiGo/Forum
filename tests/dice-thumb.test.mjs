import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { createForum } from '../server/index.mjs';

function pngChunk(type, data) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

const png = Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  pngChunk('IHDR', Buffer.from('00000200000002000800000000', 'hex')),
  pngChunk('IDAT', deflateSync(Buffer.alloc(513 * 512))),
  pngChunk('IEND', Buffer.alloc(0)),
]);

async function exercise(t, serverFactory) {
  const calls = [];
  let reply = () => new Response(png, { headers: { 'Content-Type': 'image/png' } });
  const server = serverFactory(async (url, init) => {
    calls.push({ url, init });
    await new Promise((resolve) => setTimeout(resolve, 20));
    return reply();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/avatars/dice-thumb/';
  const url = base + '00123.png';
  const headers = { Cookie: 'private=fixture', 'X-Forwarded-For': '192.0.2.1', Referer: 'https://example.test/' };
  for (const suffix of ['1.svg', 'x.png', '1.png?name=foo', '1'.repeat(129) + '.png']) {
    assert.equal((await fetch(base + suffix)).status, 404);
  }
  assert.equal((await fetch(url, { method: 'POST' })).status, 404);
  assert.equal(calls.length, 0);
  const pair = await Promise.all([fetch(url, { headers }), fetch(url)]);
  for (const res of pair) {
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(res.headers.get('set-cookie'), null);
    assert.match(res.headers.get('cache-control'), /immutable/);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), png);
  }
  const head = await fetch(url, { method: 'HEAD' });
  assert.equal(Number(head.headers.get('content-length')), png.length);
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://dice-thumb.oswiigo.com/v1/00123.png');
  const { init } = calls[0];
  assert.equal(init.headers, undefined);
  assert.equal(init.credentials, 'omit');
  assert.equal(init.redirect, 'error');
  assert.ok(init.signal instanceof AbortSignal);

  const retry = base + '2.png';
  for (const bad of [
    () => Response.redirect('https://example.test/'),
    () => new Response(png, { headers: { 'Content-Type': 'text/html' } }),
    () => new Response(png.subarray(0, -1), { headers: { 'Content-Type': 'image/png' } }),
    () => new Response(Buffer.alloc(65537), { headers: { 'Content-Type': 'image/png' } }),
    () => { throw Error('offline'); },
  ]) {
    reply = bad;
    const response = await fetch(retry);
    assert.equal(response.status, 503);
    assert.match(response.headers.get('cache-control'), /no-store/);
  }
  reply = () => new Response(png, { headers: { 'Content-Type': 'image/png' } });
  assert.equal((await fetch(retry)).status, 200);
}

test('default avatars are cached, validated and fetched without user headers', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'forum-dice-thumb-'));
  await exercise(t, (fetchImpl) => {
    const { server } = createForum({ env: { DATA_DIR: dir }, fetchImpl });
    server.once('close', () => rmSync(dir, { recursive: true, force: true }));
    return server;
  });
});
