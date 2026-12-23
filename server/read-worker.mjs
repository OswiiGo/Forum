import { attachAvatars } from './avatar.mjs';
// Only bounded, read-only routes run here. Keep authorization,
// attachment metadata and the page of content in the same database snapshot.
import { parentPort, workerData } from 'node:worker_threads';
import { openReader } from './database-setup.mjs';
import { state } from './db.mjs';
import { ApiError, userByDigest } from './security.mjs';
import { forumRoute } from './forum.mjs';
import { describeMedia } from './media.mjs';

const db = openReader(workerData.DATA_DIR, workerData);
if (!db.readOnly) throw Error('Read-only session required.');
const media = { present: (row) => describeMedia(row) };
parentPort.on('message', (request) => {
  if (!request) {
    db.close();
    parentPort.close();
    return;
  }
  const { path, query, key } = request;
  try {
    db.exec('BEGIN');
    const user = userByDigest(db, key);
    const result =
      path === '/api/state'
        ? state(db, user)
        : forumRoute({ db, user, media }, 'GET', path, new URLSearchParams(query), {});
    attachAvatars(db, result);
    db.exec('COMMIT');
    parentPort.postMessage({ status: 200, body: JSON.stringify(result) });
  } catch (error) {
    if (!db.closed) {
      try {
        db.exec('ROLLBACK');
      } catch {
        parentPort.postMessage({ failed: true });
        return;
      }
    }
    if (error instanceof ApiError)
      parentPort.postMessage({ status: error.status, body: JSON.stringify(error.body) });
    else parentPort.postMessage({ failed: true });
  }
});
