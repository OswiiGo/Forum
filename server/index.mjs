import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openManagedDatabase } from './database-setup.mjs';
import { installed } from './db.mjs';
import { ApiError, configureAccess, missing } from './security.mjs';
import { createDiceThumb } from './dice-thumb.mjs';
import { createApi } from './api.mjs';

import { serveUi, inside, json } from './http.mjs';
export { serveUi };

const root = dirname(dirname(fileURLToPath(import.meta.url)));
export function createForum({
  env = process.env,
  dist = join(root, 'dist'),
  authGuard,
  fetchImpl = globalThis.fetch,
} = {}) {
  const dir = resolve(env.DATA_DIR || join(root, 'data'));
  if (inside(dist, dir)) throw new Error('DATA_DIR must be outside the public dist directory.');
  const db = openManagedDatabase(dir, env);
  let access, api;
  try {
    access = configureAccess(env, dir, installed(db));
    api = createApi({ db, access, env: { ...env, DATA_DIR: dir }, authGuard });
  } catch (error) {
    db.close();
    throw error;
  }
  const serveDiceThumb = createDiceThumb(fetchImpl);
  const server = createServer({ requestTimeout: 120_000, headersTimeout: 15_000 }, async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; form-action 'self'",
    );
    try {
      if (!req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) missing();
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/avatars/dice-thumb/')) return await serveDiceThumb(req, res);
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) await api(req, res, url);
      else await serveUi(req, res, url.pathname, dist);
    } catch (error) {
      if (!req.complete) req.resume();
      if (res.headersSent) return res.destroy();
      res.setHeader('Cache-Control', 'no-store');
      if (error.status === 503 || db.closed || error.code?.startsWith('ERR_SQLITE_BUSY')) {
        res.setHeader('Retry-After', '2');
        if (error.status !== 503)
          return json(res, 503, {
            error: 'database_unavailable',
            message: 'Database temporarily unavailable.',
          });
      }
      if (error instanceof ApiError) return json(res, error.status, error.body);
      console.error(
        'Forum request failed:',
        error.name,
        error.code,
        error.stack?.split('\n').find((line) => line.startsWith('    at ')),
      );
      json(res, 500, { error: 'internal_error', message: 'Unable to complete the request.' });
    }
  });
  server.once('close', () => {
    api.close();
    db.close();
  });
  return { server, db, host: access.host, dir, requiresToken: access.requiresToken };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server, host, dir, requiresToken } = createForum();
  const port = Number(process.env.PORT || 4180);
  server.listen(port, host, () => {
    console.log('OswiiGo Forum listening on ' + host + ':' + server.address().port);
    if (requiresToken && !process.env.SETUP_TOKEN)
      console.log('Read setup token from ' + join(dir, 'setup-token'));
  });
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close());
}
