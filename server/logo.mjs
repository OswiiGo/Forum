import { createHash } from 'node:crypto';
import { crc32, inflateSync } from 'node:zlib';
import { fail, missing } from './security.mjs';

const maxBytes = 512 * 1024;
const maxSide = 2048;
function check(valid) {
  if (!valid)
    fail(400, 'invalid_logo', 'Use a valid static PNG, JPEG or WebP image up to 2048 × 2048.', 'dataUrl');
}
function dimensions(width, height) {
  check(width > 0 && height > 0 && width <= maxSide && height <= maxSide);
  return [width, height];
}

// Validate the container, including chunk boundaries, CRCs and decompressed scanline lengths.
// No external tools are invoked and no caller-supplied path is ever opened.
// Profile images retain the rendering data, without location, author,
// thumbnail and other optional metadata included by cameras and editors.
export function png(bytes, clean) {
  const parts = clean ? [bytes.subarray(0, 8)] : null;
  check(bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a');
  let width, height, bits, interlace, indexed, palette;
  const chunks = [];
  for (let pos = 8; pos + 12 <= bytes.length; ) {
    const len = bytes.readUInt32BE(pos);
    const end = pos + len + 12;
    check(end <= bytes.length);
    const type = bytes.toString('latin1', pos + 4, pos + 8);
    const data = bytes.subarray(pos + 8, end - 4);
    check(crc32(bytes.subarray(pos + 4, end - 4)) === bytes.readUInt32BE(end - 4));
    if (pos === 8) check(type === 'IHDR');
    if (clean && ['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'sRGB', 'gAMA', 'cHRM'].includes(type))
      parts.push(bytes.subarray(pos, end));
    if (type === 'IHDR') {
      check(pos === 8 && len === 13);
      [width, height] = dimensions(data.readUInt32BE(0), data.readUInt32BE(4));
      const depth = data[8],
        color = data[9];
      const depths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
      check(depths[color]?.includes(depth) && data[10] === 0 && data[11] === 0 && data[12] <= 1);
      bits = depth * { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color];
      indexed = color === 3;
      interlace = data[12];
    } else if (type === 'PLTE') {
      check(!palette && !chunks.length && len >= 3 && len <= 768 && len % 3 === 0);
      palette = true;
    } else if (type === 'IDAT') {
      check(!indexed || palette);
      chunks.push(data);
    } else if (type === 'IEND') {
      check(end === bytes.length && !len && chunks.length);
      const passes = interlace
        ? [
            [0, 0, 8, 8],
            [4, 0, 8, 8],
            [0, 4, 4, 8],
            [2, 0, 4, 4],
            [0, 2, 2, 4],
            [1, 0, 2, 2],
            [0, 1, 1, 2],
          ]
        : [[0, 0, 1, 1]];
      const rows = [];
      let expected = 0;
      for (const [x, y, sx, sy] of passes) {
        if (x >= width || y >= height) continue;
        const stride = 1 + Math.ceil((Math.ceil((width - x) / sx) * bits) / 8);
        for (let line = y; line < height; line += sy) {
          rows.push(expected);
          expected += stride;
        }
      }
      let pixels;
      try {
        pixels = inflateSync(Buffer.concat(chunks), { maxOutputLength: expected });
      } catch {
        check(false);
      }
      check(pixels.length === expected && rows.every((offset) => pixels[offset] <= 4));
      return clean ? Buffer.concat(parts) : bytes;
    } else {
      check(/^[a-z][a-zA-Z]{3}$/.test(type) && !['acTL', 'fcTL', 'fdAT'].includes(type));
    }
    pos = end;
  }
  check(false);
}

function jpeg(bytes, clean) {
  const parts = clean ? [bytes.subarray(0, 2)] : null;
  check(bytes.length >= 16 && bytes.readUInt16BE(0) === 0xffd8);
  let frame = false,
    scanned = false;
  let pos = 2;
  while (pos < bytes.length) {
    const segment = pos;
    check(bytes[pos] === 0xff);
    while (bytes[pos] === 0xff) pos++;
    const marker = bytes[pos++];
    if (marker === 0xd9) {
      check(frame && scanned && pos === bytes.length);
      if (!clean) return bytes;
      parts.push(bytes.subarray(segment, pos));
      return Buffer.concat(parts);
    }
    check(pos + 2 <= bytes.length);
    const len = bytes.readUInt16BE(pos);
    check(len >= 2 && pos + len <= bytes.length);
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      check(!frame && len >= 11 && bytes[pos + 2] === 8);
      const components = bytes[pos + 7];
      check([1, 3, 4].includes(components) && len === 8 + components * 3);
      dimensions(bytes.readUInt16BE(pos + 5), bytes.readUInt16BE(pos + 3));
      frame = true;
    }
    if (marker === 0xda) {
      check(frame && len >= 8 && len === 6 + 2 * bytes[pos + 2]);
      pos += len;
      const start = pos;
      while (pos < bytes.length) {
        if (bytes[pos] !== 0xff) pos++;
        else if (bytes[pos + 1] === 0 || (bytes[pos + 1] >= 0xd0 && bytes[pos + 1] <= 0xd7)) pos += 2;
        else break;
      }
      check(pos > start);
      scanned = true;
    } else pos += len;
    if (clean && !(marker >= 0xe0 && marker <= 0xef) && marker !== 0xfe)
      parts.push(bytes.subarray(segment, pos));
  }
  check(false);
}

function webp(bytes, clean) {
  const parts = clean ? [bytes.subarray(0, 12)] : null;
  check(
    bytes.length >= 26 &&
      bytes.toString('latin1', 0, 4) === 'RIFF' &&
      bytes.readUInt32LE(4) + 8 === bytes.length &&
      bytes.toString('latin1', 8, 12) === 'WEBP',
  );
  let canvas, frame;
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const type = bytes.toString('latin1', pos, pos + 4);
    const len = bytes.readUInt32LE(pos + 4);
    check(pos + 8 + len <= bytes.length && type !== 'ANIM' && type !== 'ANMF');
    const data = bytes.subarray(pos + 8, pos + 8 + len);
    if (type === 'VP8X') {
      check(pos === 12 && len === 10 && !(data[0] & 2));
      canvas = dimensions(data.readUIntLE(4, 3) + 1, data.readUIntLE(7, 3) + 1);
    } else if (type === 'VP8L') {
      check(!frame && len > 5 && data[0] === 0x2f && !(data[4] & 0xe0));
      const header = data.readUInt32LE(1);
      frame = dimensions((header & 0x3fff) + 1, ((header >>> 14) & 0x3fff) + 1);
    } else if (type === 'VP8 ') {
      check(!frame && len > 10 && !(data[0] & 1) && data.readUIntBE(3, 3) === 0x9d012a);
      frame = dimensions(data.readUInt16LE(6) & 0x3fff, data.readUInt16LE(8) & 0x3fff);
    } else check(canvas);
    const end = pos + 8 + len + (len % 2);
    if (clean && ['VP8X', 'VP8 ', 'VP8L', 'ALPH'].includes(type)) parts.push(bytes.subarray(pos, end));
    pos = end;
  }
  check(pos === bytes.length && frame && (!canvas || (canvas[0] === frame[0] && canvas[1] === frame[1])));
  if (!clean) return bytes;
  const image = Buffer.concat(parts);
  image.writeUInt32LE(image.length - 8, 4);
  if (canvas) image[20] &= 0x10; // Keep only the alpha flag after stripping metadata.
  return image;
}

export function parseImage(dataUrl, clean = false) {
  check(typeof dataUrl === 'string');
  const prefix = /^data:(image\/(?:png|jpeg|webp));base64,/.exec(dataUrl);
  check(prefix);
  const mime = prefix[1];
  const value = dataUrl.slice(prefix[0].length);
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > maxBytes) fail(413, 'too_large', 'Image exceeds 512 KiB.', 'dataUrl');
  check(bytes.length && bytes.toString('base64') === value);
  const validate = { 'image/png': png, 'image/jpeg': jpeg, 'image/webp': webp }[mime];
  const image = validate(bytes, clean);
  return { digest: createHash('sha256').update(image).digest('hex'), mime, bytes: image };
}

export function uploadLogo(db, dataUrl) {
  const { digest, mime, bytes } = parseImage(dataUrl);
  db.prepare('INSERT OR REPLACE INTO site_logo(id,digest,mime,content) VALUES(1,?,?,?)').run(
    digest,
    mime,
    bytes,
  );
}

export function serveLogo(db, res, digest) {
  const row = db.prepare('SELECT mime,content FROM site_logo WHERE id=1 AND digest=?').get(digest);
  if (!row) missing();
  res.writeHead(200, {
    'Content-Type': row.mime,
    'Content-Length': row.content.length,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(row.content);
}
