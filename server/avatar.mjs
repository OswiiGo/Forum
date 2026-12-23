import { transaction } from './db.mjs';
import { parseImage } from './logo.mjs';
import { fail, invalid, missing, requireUser } from './security.mjs';

export const avatarPath = /^\/api\/avatar\/([1-9]\d{0,15})\/([a-f0-9]{64})$/;

function avatarUrl(id, digest, round) {
  return '/api/avatar/' + id + '/' + digest + (round ? '?round=' + round : '');
}

// Only these response fields represent people. A category, badge or post may
// also have an id and name. Never infer an account from those fields alone.
export function attachAvatars(db, response, round) {
  const people = new Map();
  function add(person) {
    if (!Number.isSafeInteger(person?.id) || person.id <= 0) return;
    if (!people.has(person.id)) people.set(person.id, []);
    people.get(person.id).push(person);
  }
  function post(item) {
    add(item?.author);
    add(item?.repostedBy);
  }
  function grant(item) {
    add(item?.user);
    add(item?.grantor);
  }
  add(response.user);
  add(response.profile);
  response.users?.forEach(add);
  grant(response.grant);
  response.grants?.forEach(grant);
  post(response.topic);
  post(response.reply);
  for (const key of ['topics', 'recent', 'replies', 'items', 'myReviews']) response[key]?.forEach(post);
  if (!people.size) return response;

  const ids = [...people.keys()];
  const rows = db
    .prepare(
      'SELECT user_id,digest FROM user_avatars WHERE user_id IN (' + ids.map(() => '?').join(',') + ')',
    )
    .all(...ids);
  for (const row of rows) {
    const url = avatarUrl(row.user_id, row.digest, round);
    for (const person of people.get(row.user_id)) person.avatarUrl = url;
  }
  return response;
}

export function changeAvatar(db, user, method, input, round) {
  requireUser(user);
  if (method !== 'PUT' && method !== 'DELETE') missing();
  if (Object.keys(input).some((key) => method === 'DELETE' || key !== 'dataUrl')) invalid('dataUrl');
  let image;
  if (method === 'PUT') {
    try {
      image = parseImage(input.dataUrl, true);
    } catch (error) {
      if (error.body?.error === 'invalid_logo') fail(400, 'invalid_avatar', error.body.message, 'dataUrl');
      throw error;
    }
  }
  // One transaction also preserves the old image on a failed overwrite.
  return transaction(db, () => {
    db.prepare('DELETE FROM user_avatars WHERE user_id=?').run(user.id);
    if (!image) return { avatarUrl: null };
    db.prepare('INSERT INTO user_avatars(user_id,digest,mime,content) VALUES(?,?,?,?)').run(
      user.id,
      image.digest,
      image.mime,
      image.bytes,
    );
    return { avatarUrl: avatarUrl(user.id, image.digest, round) };
  });
}

export function serveAvatar(db, req, res, match) {
  const id = Number(match[1]);
  if (!Number.isSafeInteger(id)) missing();
  const row = db
    .prepare('SELECT mime,content FROM user_avatars WHERE user_id=? AND digest=?')
    .get(id, match[2]);
  if (!row || !['image/png', 'image/jpeg', 'image/webp'].includes(row.mime)) missing();
  res.writeHead(200, {
    'Cache-Control': 'private, no-store',
    'Content-Type': row.mime,
    'Content-Length': row.content.length,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(req.method === 'HEAD' ? undefined : row.content);
}
