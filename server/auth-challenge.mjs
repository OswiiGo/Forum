import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { ApiError, clientIp, fail } from './security.mjs';

// Rasterize on the server. No font, answer, SVG text or speech transcript is sent to a client.
const glyphs = [
  null,
  [4, 12, 4, 4, 4, 4, 14],
  [14, 17, 1, 2, 4, 8, 31],
  [30, 1, 1, 14, 1, 1, 30],
  [2, 6, 10, 18, 31, 2, 2],
  [31, 16, 16, 30, 1, 1, 30],
  [14, 16, 16, 30, 17, 17, 14],
  [31, 1, 2, 4, 8, 8, 8],
  [14, 17, 17, 14, 17, 17, 14],
  [14, 17, 17, 15, 1, 1, 14],
];

function chunk(name, bytes) {
  const result = Buffer.alloc(12 + bytes.length);
  result.writeUInt32BE(bytes.length);
  result.write(name, 4);
  bytes.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

function image(answer) {
  const width = 200,
    height = 56;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // 8-bit grayscale
  const pixels = Buffer.alloc((width + 1) * height, 245);
  for (let y = 0; y < height; y++) pixels[y * (width + 1)] = 0;
  const put = (x, y, value) => {
    pixels[y * (width + 1) + 1 + x] = value;
  };
  for (let i = 0; i < 450; i++) put(randomInt(width), randomInt(height), randomInt(125, 221));
  for (let i = 0; i < answer.length; i++) {
    const glyph = glyphs[answer[i]],
      x0 = 8 + 40 * i + randomInt(-3, 4),
      y0 = randomInt(7, 15);
    const tilt = randomInt(-18, 19) / 100,
      bend = randomInt(6);
    const ink = randomInt(15, 75);
    for (let y = 0; y < 35; y++) {
      const shift = Math.round(tilt * (y - 17) + 1.2 * Math.sin(bend + y / 7));
      for (let x = 0; x < 25; x++) {
        if (glyph[Math.floor(y / 5)] & (16 >> Math.floor(x / 5))) put(x0 + shift + x, y0 + y, ink);
      }
    }
  }
  const png = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return 'data:image/png;base64,' + png.toString('base64');
}

// A nonverbal alternative: count the distinct short notes in each of five groups.
// Using a fixed duration keeps the response size independent of the answer.
function audio(answer) {
  const hz = 8000,
    seconds = 18;
  const wav = Buffer.alloc(44 + seconds * hz, 128);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(hz, 24);
  wav.writeUInt32LE(hz, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  let offset = 44 + hz / 4;
  for (let group = 0; group < answer.length; group++) {
    const frequency = (group % 2 ? 690 : 490) + randomInt(-30, 31);
    for (let note = 0; note < Number(answer[group]); note++) {
      const samples = randomInt(1040, 1260);
      for (let i = 0; i < samples; i++) {
        const envelope = Math.min(i / 100, (samples - i) / 100, 1);
        wav[offset + i] = 128 + Math.round(77 * envelope * Math.sin((2 * Math.PI * i * frequency) / hz));
      }
      offset += randomInt(2100, 2350);
    }
    offset += hz;
  }
  return 'data:audio/wav;base64,' + wav.toString('base64');
}

const ttl = 120_000;
const windowMs = 30 * 60_000;
const token = () => randomBytes(24).toString('hex');
const hash = (value) => createHash('sha256').update(value).digest();
const opaque = (value) => hash(value).toString('hex');
const generate = () => Array.from({ length: 5 }, () => randomInt(1, 10)).join('');

function limited(res, ms) {
  const retryAfter = Math.max(1, Math.ceil(ms / 1000));
  res.setHeader('Retry-After', String(retryAfter));
  const error = new ApiError(429, 'rate_limited', 'Too many attempts. Try again later.');
  error.body.retryAfter = retryAfter;
  throw error;
}

function network(ip) {
  if (!ip.includes(':')) return ip;
  const [prefix, suffix] = ip.split('::');
  const left = prefix ? prefix.split(':') : [];
  const right = suffix ? suffix.split(':') : [];
  return [...left, ...Array(8 - left.length - right.length).fill('0'), ...right].slice(0, 4).join(':');
}

// State belongs to this API instance only. Tests can inject time and a deterministic
// answer generator. The application does not read any bypass flag or fixed answer.
export function createAuthGuard({
  secure = false,
  env = {},
  now = Date.now,
  generateAnswer = generate,
} = {}) {
  const cookie = (secure ? '__Host-' : '') + 'oswiigo_challenge=';
  const challenges = new Map(),
    attempts = new Map(),
    requests = new Map();
  function clean(map, time) {
    for (const [key, value] of map) if (value.expires <= time) map.delete(key);
  }
  function client(req, res, create) {
    const ip = network(clientIp(req, env));
    let value = (req.headers.cookie || '')
      .split(';')
      .map((v) => v.trim())
      .find((v) => v.startsWith(cookie))
      ?.slice(cookie.length);
    if (!/^[a-f0-9]{48}$/.test(value || '')) {
      if (!create) return { ip };
      value = token();
    }
    if (create)
      res.setHeader(
        'Set-Cookie',
        cookie + value + '; HttpOnly; Path=/; SameSite=Strict; Max-Age=1800' + (secure ? '; Secure' : ''),
      );
    return { ip, owner: opaque(value) };
  }
  function check(keys, time, res) {
    let until = 0;
    for (const [key] of keys) {
      const record = attempts.get(key);
      if (record?.expires <= time) attempts.delete(key);
      else if (record) until = Math.max(until, record.until);
    }
    if (until > time) limited(res, until - time);
  }
  function penalize(keys, time) {
    for (const [key, threshold] of keys) {
      const entry = attempts.get(key) || { count: 0, until: 0 };
      if (entry.expires <= time) entry.count = 0;
      entry.count++;
      entry.expires = time + windowMs;
      if (entry.count >= threshold) {
        const wait = Math.min(900, 30 * 2 ** Math.min(5, entry.count - threshold));
        entry.until = time + wait * 1000;
      }
      attempts.set(key, entry);
    }
  }
  function challenge(req, res) {
    const site = req.headers['sec-fetch-site'];
    if (site && !['same-origin', 'none'].includes(site))
      fail(403, 'invalid_origin', 'Use the configured forum origin.');
    const time = now();
    const { ip, owner } = client(req, res, true);
    check([['source:' + ip], ['session:' + owner]], time, res);
    for (const [key, max] of [
      ['all', 300],
      ['source:' + ip, 40],
      ['session:' + owner, 16],
    ]) {
      let row = requests.get(key);
      if (!row || row.expires <= time) {
        if (requests.size >= 3000) clean(requests, time);
        if (requests.size >= 3000) limited(res, 60_000);
        row = { count: 0, expires: time + 60_000 };
        requests.set(key, row);
      }
      if (++row.count > max) limited(res, row.expires - time);
    }
    clean(challenges, time);
    if (challenges.size >= 1000) limited(res, ttl);
    const id = token(),
      answer = generateAnswer(),
      expiresAt = time + ttl;
    challenges.set(id, { ip, owner, digest: hash(id + answer), expires: expiresAt });
    return { id, image: image(answer), audio: audio(answer), serverTime: time, expiresAt };
  }
  function begin(req, res, email, input) {
    const time = now();
    const { ip, owner } = client(req, res, false);
    const source = [['source:' + ip, 15]];
    if (owner) source.push(['session:' + owner, 5]);
    const account = opaque(String(email).trim().normalize('NFC').toLowerCase());
    const credentials = [
      ['account:' + account, 10],
      ['pair:' + ip + '/' + account, 5],
    ];
    const keys = [...source, ...credentials];
    if (attempts.size > 9996) clean(attempts, time);
    if (attempts.size > 9996) limited(res, 60_000);
    const { captchaId, captcha } = input;
    const challenge = challenges.get(captchaId);
    const bound = challenge && owner && owner === challenge.owner && ip === challenge.ip;
    if (bound) challenges.delete(captchaId);
    check(keys, time, res);
    if (
      !bound ||
      challenge.expires <= time ||
      typeof captcha !== 'string' ||
      !/^[1-9]{5}$/.test(captcha) ||
      !timingSafeEqual(hash(captchaId + captcha), challenge.digest)
    ) {
      // Invalid challenges count only against the caller, never an arbitrary victim's account.
      penalize(source, time);
      check(source, time, res);
      if (!captchaId || !captcha) fail(403, 'captcha_required', 'Enter the verification code.', 'captcha');
      fail(403, 'captcha_invalid', 'The verification code is incorrect or expired.', 'captcha');
    }
    let done = false;
    function failure() {
      if (done) return;
      done = true;
      penalize(keys, now());
      check(keys, now(), res);
    }
    return {
      success() {
        if (done) return;
        done = true;
        // A success cannot erase source-wide failures against other accounts.
        for (const [key] of credentials) attempts.delete(key);
        attempts.delete('session:' + owner);
      },
      failure,
      fail() {
        failure();
        fail(401, 'invalid_credentials', 'Incorrect email or password.');
      },
    };
  }
  return { begin, challenge };
}
