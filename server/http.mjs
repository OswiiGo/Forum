import { extname, isAbsolute, join, relative } from 'node:path';
import { readFile, realpath } from 'node:fs/promises';
import { missing } from './security.mjs';
export function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.webmanifest': 'application/manifest+json',
};
export function inside(parent, file) {
  const path = relative(parent, file);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('../') && !path.startsWith('..\\');
}
export async function serveUi(req, res, path, dir) {
  if (req.method !== 'GET' && req.method !== 'HEAD') missing();
  if (!/^\/[\w./-]*$/.test(path) || path.includes('/.')) missing();
  const requested = path === '/' || (!extname(path) && !path.startsWith('/assets/')) ? '/index.html' : path;
  const type = types[extname(requested)];
  if (!type) missing();
  let content;
  try {
    const base = await realpath(dir);
    const file = await realpath(join(base, requested));
    if (!inside(base, file)) missing();
    content = await readFile(file);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) missing();
    throw error;
  }
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': content.length,
    'Cache-Control': /^\/assets\/[^/]+-[\w-]{8,}\./.test(requested)
      ? 'public,max-age=31536000,immutable'
      : requested.endsWith('.html')
        ? 'public, no-cache, no-transform'
        : 'no-cache',
  });
  res.end(content);
}
