import { png as validatePng } from './logo.mjs';
import { missing } from './security.mjs';

const limit = 64 * 1024;
async function load(fetchImpl, id) {
  // Only this numeric ID goes to dice-thumb. Never relay cookies, IPs or request headers.
  const response = await fetchImpl('https://dice-thumb.oswiigo.com/v1/' + id + '.png', {
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(5000),
  });
  if (response.status !== 200 || response.headers.get('content-type') !== 'image/png' ||
      Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    return null;
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) return null;
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (length < 33 || bytes.readUInt32BE(16) !== 512 || bytes.readUInt32BE(20) !== 512) return null;
  return validatePng(bytes, true);
}

export function createDiceThumb(fetchImpl = globalThis.fetch) {
  const cache = new Map();
  const pending = new Map();
  return async function serveDiceThumb(req, res) {
    const match = /^\/avatars\/dice-thumb\/([0-9]{1,128})\.png$/.exec(req.url);
    if (!match || !['GET', 'HEAD'].includes(req.method)) missing();
    const id = match[1];
    let image = cache.get(id);
    if (!image) {
      if (!pending.has(id) && pending.size < 32) {
        const request = load(fetchImpl, id)
          .then((bytes) => {
            if (bytes) {
              if (cache.size >= 256) cache.delete(cache.keys().next().value);
              cache.set(id, bytes);
            }
            return bytes;
          })
          .catch(() => null)
          .finally(() => pending.delete(id));
        pending.set(id, request);
      }
      image = await pending.get(id);
    }
    if (!image) {
      res.writeHead(503, { 'Cache-Control': 'no-store', 'Retry-After': '5' });
      return res.end();
    }
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': image.length,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    res.end(req.method === 'HEAD' ? undefined : image);
  };
}
