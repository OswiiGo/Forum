import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomInt, randomUUID } from 'node:crypto';
import { createAuthGuard } from '../server/auth-challenge.mjs';
import { ApiError, clientIp } from '../server/security.mjs';
import { createForum } from '../server/index.mjs';

const randomDigits = () => Array.from({ length: 5 }, () => randomInt(1, 10)).join('');
const account = 'tester@example.test';
function fixture() {
  let time = Date.now(),
    answer;
  const guard = createAuthGuard({
    secure: true,
    now: () => time,
    generateAnswer: () => (answer = randomDigits()),
  });
  function visitor(ip = '192.0.2.1') {
    const req = { socket: { remoteAddress: ip }, headers: {} };
    const res = {
      setHeader(key, value) {
        if (key === 'Retry-After') res.wait = Number(value);
        if (key === 'Set-Cookie') {
          assert.ok(value.startsWith('__Host-oswiigo_challenge='));
          assert.ok(
            ['HttpOnly', 'SameSite=Strict', 'Secure', 'Path=/'].every((flag) => value.includes(flag)),
          );
          req.headers.cookie = value.split(';')[0];
        }
      },
    };
    return {
      req,
      res,
      challenge() {
        const data = guard.challenge(req, res);
        return { data, input: { captchaId: data.id, captcha: answer } };
      },
      begin: (input, email = account) => guard.begin(req, res, email, input),
      wrong(email = account) {
        this.begin(this.challenge().input, email).fail();
      },
    };
  }
  return {
    advance: (ms) => {
      time += ms;
    },
    visitor,
  };
}

function rejects(fn, status, code, retryAfter) {
  assert.throws(
    fn,
    (err) =>
      err instanceof ApiError &&
      err.status === status &&
      err.body.error === code &&
      (retryAfter === undefined || err.body.retryAfter === retryAfter),
  );
}

test('a fresh challenge provides a raster image and keyboard-playable audio with no plaintext answer fields', () => {
  const { visitor } = fixture();
  const client = visitor();
  const { data } = client.challenge();
  assert.deepEqual(Object.keys(data).sort(), ['audio', 'expiresAt', 'id', 'image', 'serverTime']);
  assert.equal(data.expiresAt - data.serverTime, 120000);
  assert.ok(data.image.startsWith('data:image/png;base64,'));
  assert.ok(data.audio.startsWith('data:audio/wav;base64,'));
  const image = Buffer.from(data.image.split(',')[1], 'base64');
  const audio = Buffer.from(data.audio.split(',')[1], 'base64');
  assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(audio.toString('ascii', 0, 4), 'RIFF');
  assert.equal(audio.toString('ascii', 8, 12), 'WAVE');
  assert.equal(audio.readUInt32LE(40), audio.length - 44);
  assert.ok(audio.subarray(44).some((sample) => sample !== 128));
  assert.ok(data.id !== client.challenge().data.id);
});

test('attempts bind to the requesting browser and network, expire after two minutes and are single-use', () => {
  const { visitor, advance } = fixture();
  const owner = visitor();
  const outsider = visitor();
  outsider.req.headers['sec-fetch-site'] = 'cross-site';
  rejects(() => outsider.challenge(), 403, 'invalid_origin');
  rejects(() => owner.begin({}), 403, 'captcha_required');
  const once = owner.challenge().input;
  rejects(() => visitor().begin(once), 403, 'captcha_invalid');
  const elsewhere = visitor('192.0.2.2');
  elsewhere.req.headers.cookie = owner.req.headers.cookie;
  rejects(() => elsewhere.begin(once), 403, 'captcha_invalid');
  owner.begin(once).success();
  rejects(() => owner.begin(once), 403, 'captcha_invalid');
  const incorrect = owner.challenge().input;
  rejects(() => owner.begin({ ...incorrect, captcha: '00000' }), 403, 'captcha_invalid');
  rejects(() => owner.begin(incorrect), 403, 'captcha_invalid');
  const expired = owner.challenge().input;
  advance(120000);
  rejects(() => owner.begin(expired), 403, 'captcha_invalid');
});

test('account and address lockouts grow even with new cookies and correctly completed challenges', () => {
  const { visitor, advance } = fixture();
  for (let n = 0; n < 4; n++) rejects(() => visitor().wrong(), 401, 'invalid_credentials');
  const same = visitor();
  rejects(() => same.wrong(account.toUpperCase()), 429, 'rate_limited', 30);
  assert.equal(same.res.wait, 30);
  rejects(() => visitor().wrong(), 429, 'rate_limited', 30);
  advance(30000);
  rejects(() => visitor().wrong(), 429, 'rate_limited', 60);
  advance(60000);
  rejects(() => visitor().wrong(), 429, 'rate_limited', 120);
  advance(1800001);
  const ok = visitor();
  ok.begin(ok.challenge().input).success();
});

test('changing sources does not defeat account limits, rotating accounts does not defeat source limits', () => {
  const { visitor } = fixture();
  for (let n = 1; n <= 9; n++) rejects(() => visitor('198.51.100.' + n).wrong(), 401, 'invalid_credentials');
  rejects(() => visitor('198.51.100.10').wrong(), 429, 'rate_limited', 30);
  for (let n = 1; n <= 14; n++)
    rejects(() => visitor().wrong(n + '@example.test'), 401, 'invalid_credentials');
  rejects(() => visitor().wrong('other@example.test'), 429, 'rate_limited', 30);
  rejects(() => visitor().challenge(), 429, 'rate_limited', 30);
});

test('a session limits bad codes and excessive image requests independently of passwords', () => {
  const { visitor } = fixture();
  const a = visitor();
  for (let n = 0; n < 4; n++) {
    const { input } = a.challenge();
    rejects(() => a.begin({ ...input, captcha: 'wrong' }), 403, 'captcha_invalid');
  }
  rejects(() => a.begin({}), 429, 'rate_limited', 30);
  const b = visitor();
  for (let n = 0; n < 16; n++) b.challenge();
  rejects(() => b.challenge(), 429, 'rate_limited', 60);
});

test('only a configured direct peer may supply a single valid X-Real-IP', () => {
  const req = {
    socket: { remoteAddress: '::ffff:127.0.0.1' },
    headers: {
      'x-real-ip': '198.51.100.2',
      'x-forwarded-for': '203.0.113.4',
    },
  };
  const env = { TRUST_PROXY_IP: '127.0.0.1' };
  assert.equal(clientIp(req), '127.0.0.1');
  assert.equal(clientIp(req, { TRUST_PROXY_IP: '127.0.0.2' }), '127.0.0.1');
  assert.equal(clientIp(req, env), '198.51.100.2');
  req.headers['x-real-ip'] = '198.51.100.1, 192.0.2.5';
  assert.equal(clientIp(req, env), '127.0.0.1');
  req.headers['x-real-ip'] = '2001:db8::1';
  assert.equal(clientIp(req, env), '2001:db8::1');
});

test('live HTTP routes enforce CAPTCHA on the first registration and login and consume failed attempts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'forum-auth-'));
  let answer;
  const authGuard = createAuthGuard({ generateAnswer: () => (answer = randomDigits()) });
  const { server } = createForum({
    env: { DATA_DIR: join(dir, 'data') },
    dist: join(dir, 'dist'),
    authGuard,
  });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const cookies = new Map();
  async function call(route, data, expected = 200) {
    const response = await fetch(origin + '/api/' + route, {
      method: data ? 'POST' : 'GET',
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        Cookie: [...cookies.values()].join('; '),
      },
      body: JSON.stringify(data),
    });
    const result = await response.json();
    assert.equal(response.status, expected, route);
    assert.match(response.headers.get('cache-control'), /no-store/);
    for (const entry of response.headers.getSetCookie())
      cookies.set(entry.split('=')[0], entry.split(';')[0]);
    return result;
  }
  async function solve() {
    const { id } = await call('auth/challenge');
    return { captchaId: id, captcha: answer };
  }
  const user = { username: 'Example', email: account, password: randomUUID() };
  await call('setup', { username: 'Administrator', email: 'admin@example.test', password: randomUUID() });
  await call('logout', {});
  assert.equal((await call('register', user, 403)).error, 'captcha_required');
  const first = await solve();
  assert.equal((await call('register', { ...user, ...first })).user.role, 'member');
  await call('logout', {});
  assert.equal((await call('login', user, 403)).error, 'captcha_required');
  assert.equal((await call('login', { ...user, ...first }, 403)).error, 'captcha_invalid');
  const next = await solve();
  assert.equal(
    (await call('login', { ...user, ...next, password: randomUUID() }, 401)).error,
    'invalid_credentials',
  );
  assert.equal((await call('login', { ...user, ...next }, 403)).error, 'captcha_invalid');
  assert.equal((await call('login', { ...user, ...(await solve()) })).user.name, user.username);
});
