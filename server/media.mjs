import { randomUUID } from 'node:crypto';
import { createReadStream, mkdirSync, lstatSync, existsSync } from 'node:fs';
import { open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { installed, transaction } from './db.mjs';
import { fail, missing, invalid, requireUser, deny } from './security.mjs';

const MiB = 1024 ** 2;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const invalidMedia = () => fail(400, 'invalid_media', 'Choose up to six attachments for this post.');
const tooLarge = () => fail(413, 'too_large', 'This upload exceeds the size limit.');
const unsupported = () => fail(415, 'unsupported_media', 'Choose a supported image, video or audio file.');
const quota = () => fail(429, 'media_quota', 'Upload limit reached. Try again later.');
const aliases = new Map([
  ['application/ogg', 'audio/ogg'],
  ['audio/mp3', 'audio/mpeg'],
  ['audio/x-wav', 'audio/wav'],
  ['audio/wave', 'audio/wav'],
  ['audio/x-m4a', 'audio/mp4'],
  ['audio/m4a', 'audio/mp4'],
  ['video/x-m4v', 'video/mp4'],
]);
const formats = new Map([
  ['image/jpeg', [8, (h) => h.startsWith('ffd8ff')]],
  ['image/png', [8, (h) => h.startsWith('89504e470d0a1a0a0000000d49484452')]],
  ['image/gif', [8, (_, s) => /^GIF8[79]a/.test(s)]],
  ['image/webp', [8, (_, s) => s.startsWith('RIFF') && /^WEBPVP8[ LX]/.test(s.slice(8))]],
  ['video/webm', [48, (h, s) => h.startsWith('1a45dfa3') && s.includes('webm')]],
  ['video/mp4', [48, (_, s) => mp4(s)]],
  ['audio/mp4', [24, (_, s) => mp4(s)]],
  ['audio/mpeg', [24, (h, s) => s.startsWith('ID3') || /^ff(f[ab]|e[23b]|f[23])/.test(h)]],
  ['audio/ogg', [24, (_, s) => s.startsWith('OggS\x00') && /OpusHead|vorbis|FLAC/.test(s)]],
  ['audio/wav', [24, (_, s) => s.startsWith('RIFF') && s.slice(8, 12) === 'WAVE']],
]);
function mp4(s) {
  return /^ftyp(?:iso[0-9m]|mp4[12v]|M4[AVB] |avc1|dash|MSNV)/.test(s.slice(4));
}

function rangeOf(header, size) {
  if (!header) return [0, size - 1];
  const parts = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!parts || (!parts[1] && !parts[2])) return null;
  const start = parts[1] ? Number(parts[1]) : Math.max(size - Number(parts[2]), 0);
  const end = parts[1] && parts[2] ? Math.min(size - 1, Number(parts[2])) : size - 1;
  return start <= end ? [start, end] : null;
}

let uploading = 0;
const staging = 'topic_id IS NULL AND reply_id IS NULL';
const cutoff = () => new Date(Date.now() - 3600000).toISOString();
export function createMediaStore(db, dir) {
  const root = join(dir, 'media');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw new Error('Expected a private media directory.');
  const remove = (id) => {
    if (!uuid.test(id)) return;
    unlink(join(root, id)).catch((e) => {
      if (e.code !== 'ENOENT') console.error('Unable to remove media file', e.code);
    });
  };
  const prune = () => {
    if (!installed(db)) return;
    const now = cutoff();
    const expired = db
      .prepare('SELECT id FROM media WHERE ' + staging + ' AND created_at<? LIMIT 500')
      .all(now);
    if (!expired.length) return;
    db.prepare(
      'DELETE FROM media WHERE ' + staging + ' AND id IN (' + expired.map(() => '?').join(',') + ')',
    ).run(...expired.map((r) => r.id));
    for (const row of expired) remove(row.id);
  };
  const timer = setInterval(() => {
    try {
      prune();
    } catch {
      console.error('Unable to clean up expired uploads.');
    }
  }, 600000).unref();
  const close = () => clearInterval(timer);
  const present = describeMedia;
  function checkQuota(owner, size) {
    const row = db
      .prepare(
        'SELECT COUNT(*) AS n, COALESCE(SUM(byte_size),0) AS bytes FROM media WHERE owner_id=? AND ' +
          staging,
      )
      .get(owner);
    if (row.n >= 24 || Number(row.bytes) + size > 128 * MiB) quota();
  }
  async function upload(req, currentUser) {
    const user = currentUser();
    requireUser(user);
    const raw = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const mime = aliases.get(raw) || raw;
    if (!formats.has(mime) || req.headers['content-encoding']) unsupported();
    const [limit, valid] = formats.get(mime);
    const max = MiB * limit;
    const length = Number(req.headers['content-length'] || 0);
    if (length > max) tooLarge();
    if (uploading >= 8) quota();
    checkQuota(user.id, length);
    const id = randomUUID();
    const file = join(root, id);
    let size = 0,
      header = Buffer.alloc(0),
      handle;
    async function* chunks() {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > max) tooLarge();
        if (header.length < 512) header = Buffer.concat([header, chunk.subarray(0, 512 - header.length)]);
        yield chunk;
      }
    }
    uploading++;
    try {
      handle = await open(file, 'wx', 0o600);
      try {
        await handle.writeFile(chunks());
      } finally {
        await handle.close();
      }
      if (size < 16 || !valid(header.toString('hex'), header.toString('latin1'))) unsupported();
      if (currentUser()?.id !== user.id) deny();
      checkQuota(user.id, size);
      db.prepare('INSERT INTO media(id,owner_id,mime,byte_size,created_at) VALUES(?,?,?,?,?)').run(
        id,
        user.id,
        mime,
        size,
        new Date().toISOString(),
      );
      return { media: present({ id, mime, byte_size: size }) };
    } catch (e) {
      if (handle) remove(id);
      throw e;
    } finally {
      uploading--;
    }
  }
  function serve(req, res, id, allowed) {
    if (!uuid.test(id)) missing();
    const row = db
      .prepare(
        `SELECT m.mime,m.byte_size,t.user_id,t.category_id,t.members_only,t.required_plan_id,
          r.user_id AS reply_author,qt.id AS pending_topic,qr.id AS pending_reply FROM media m
     LEFT JOIN replies r ON r.id=m.reply_id JOIN topics t ON t.id=COALESCE(m.topic_id,r.topic_id)
     LEFT JOIN review_queue qt ON qt.topic_id=t.id
     LEFT JOIN review_queue qr ON qr.reply_id=r.id WHERE m.id=?`,
      )
      .get(id);
    if (!row || !allowed(row) || !formats.has(row.mime)) missing();
    const file = join(root, id);
    if (!existsSync(file)) missing();
    const size = row.byte_size;
    const range = req.headers.range;
    const bounds = rangeOf(range, size);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; media-src 'self'; img-src 'self'; sandbox; frame-ancestors 'none'",
    );
    res.setHeader('Accept-Ranges', 'bytes');
    if (!bounds) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size });
      return res.end();
    }
    const [start, end] = bounds;
    if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    res.writeHead(range ? 206 : 200, { 'Content-Type': row.mime, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    const stream = createReadStream(file, { start, end });
    res.on('close', () => stream.destroy());
    stream.on('error', () => res.destroy()).pipe(res);
  }
  return { upload, serve, remove, close, present, postLimit: 64 * MiB };
}

export function describeMedia({ id, mime, byte_size }) {
  return { id, type: mime, size: byte_size, url: '/api/media/' + id };
}
export function mediaBatch(ctx, column, rows) {
  const groups = new Map();
  if (!rows.length) return groups;
  const matches = ctx.db
    .prepare(
      'SELECT id,mime,byte_size,' +
        column +
        ' FROM media WHERE ' +
        column +
        ' IN (' +
        rows.map(() => '?').join(',') +
        ') ORDER BY position_index',
    )
    .all(...rows.map((r) => r.id));
  for (const row of matches) {
    const parent = row[column];
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent).push(ctx.media.present(row));
  }
  return groups;
}

// save() writes the parent and returns its ID. A validation failure rolls back
// both records and leaves staged attachments available for another submission.
export function savePost(ctx, column, target, requested, body, save) {
  const { db, media, user } = ctx;
  if (requested === undefined && body) return transaction(db, save);
  const removed = [];
  const result = transaction(db, () => {
    const old = target
      ? db
          .prepare('SELECT id FROM media WHERE ' + column + '=? ORDER BY position_index')
          .all(target)
          .map((r) => r.id)
      : [];
    const ids = requested === undefined ? old : requested;
    if (!Array.isArray(ids) || ids.length > 6 || new Set(ids).size !== ids.length) invalidMedia();
    if (!ids.length && !body) invalid('body');
    const id = save();
    let size = 0;
    ids.forEach((key, i) => {
      if (typeof key !== 'string' || !uuid.test(key)) invalidMedia();
      const file = db.prepare('SELECT * FROM media WHERE id=?').get(key);
      if (!file) invalidMedia();
      size += file.byte_size;
      if (size > media.postLimit) tooLarge();
      if (old.includes(key)) {
        db.prepare('UPDATE media SET position_index=? WHERE id=?').run(i, key);
      } else {
        if (file.owner_id !== user.id || file.created_at < cutoff()) invalidMedia();
        const linked = db
          .prepare(
            'UPDATE media SET ' + column + '=?,position_index=? WHERE id=? AND owner_id=? AND ' + staging,
          )
          .run(id, i, key, user.id);
        if (!linked.changes) invalidMedia();
      }
    });
    for (const key of old)
      if (!ids.includes(key)) {
        db.prepare('DELETE FROM media WHERE id=?').run(key);
        removed.push(key);
      }
    return id;
  });
  removed.forEach(media.remove);
  return result;
}

// Physical files can only be unlinked after the transaction commits.
export function deletePost(ctx, table, id) {
  const files = transaction(ctx.db, () => deleteRows(ctx.db, table, id));
  files.forEach(ctx.media.remove);
}
export function deleteRows(db, table, id) {
  const where =
    table === 'topics' ? 'topic_id=? OR reply_id IN (SELECT id FROM replies WHERE topic_id=?)' : 'reply_id=?';
  const files = db
    .prepare('SELECT id FROM media WHERE ' + where)
    .all(...(table === 'topics' ? [id, id] : [id]));
  db.prepare('DELETE FROM ' + table + ' WHERE id=?').run(id);
  return files.map((row) => row.id);
}
