import { attachAvatars, avatarPath, changeAvatar, serveAvatar } from './avatar.mjs';
import { membership } from './membership.mjs';
import { installed, readSite, state } from './db.mjs';
import { invites, register } from './invites.mjs';
import { serveLogo, uploadLogo } from './logo.mjs';
import {
  clientIp,
  credentials,
  fail,
  getUser,
  hashPassword,
  limiter,
  matches,
  readJson,
  requireAdmin,
  requireUser,
  session,
  sessionDigest,
} from './security.mjs';
import { createReadPool } from './read-pool.mjs';
import { createMediaStore } from './media.mjs';
import { forumRoute, siteFields, serveAttachment } from './forum.mjs';
import { createAuthGuard } from './auth-challenge.mjs';

import { json } from './http.mjs';
export { json };

export function createApi({ db, access, env, authGuard }) {
  const rate = limiter();
  const guard = authGuard ?? createAuthGuard({ secure: access.secure, env });
  let readers;
  function parallelReads() {
    if (readers === undefined) readers = createReadPool(env, !!db.engine);
    return readers;
  }
  const media = createMediaStore(db, env.DATA_DIR);

  function signedIn(req, res, id) {
    session(db, req, res, access.secure, id);
    const user = db.prepare('SELECT id,name,role FROM users WHERE id=?').get(id);
    return state(db, { ...user, membership: membership(db, id) });
  }

  async function auth(req, res, path, input) {
    if (path === '/api/setup' || path === '/api/setup/database') {
      if (installed(db)) fail(409, 'already_installed', 'The forum has already been set up.');
      access.checkToken(input.token);
      if (
        input.database &&
        input.database.engine !== 'sqlite' &&
        !access.secure &&
        !['localhost', '127.0.0.1', '[::1]'].includes(new URL(req.headers.origin).hostname)
      )
        fail(400, 'invalid_database', 'Use HTTPS to configure a database.');
      if (path === '/api/setup/database') {
        const result = await db.testConnection(input.database);
        return { ...result, database: input.database?.engine || db.engine || 'sqlite' };
      }
      const site = siteFields(input);
      const admin = credentials(input, true);
      const id = await db.install(input.database, site, admin, await hashPassword(admin.password));
      if (!id) fail(409, 'already_installed', 'The forum has already been set up.');
      access.finishSetup();
      return signedIn(req, res, id);
    }
    if (path === '/api/logout') {
      session(db, req, res, access.secure, null);
      return state(db, null);
    }
    if (path === '/api/register') {
      if (readSite(db).registrationMode === 'closed')
        fail(403, 'registration_closed', 'Registration is closed.');
      const attempt = guard.begin(
        req,
        res,
        typeof input.email === 'string' ? input.email.trim().toLowerCase() : '',
        input,
      );
      let id;
      try {
        id = await register(db, input);
      } catch (error) {
        attempt.failure();
        throw error;
      }
      attempt.success();
      return signedIn(req, res, id);
    }
    const { email, password } = credentials(input);
    const attempt = guard.begin(req, res, email, input);
    const account = db.prepare('SELECT id,password_hash FROM users WHERE email=?').get(email);
    if (!(await matches(password, account?.password_hash))) attempt.fail();
    attempt.success();
    if (db.prepare('SELECT banned FROM users WHERE id=?').get(account.id)?.banned) {
      fail(403, 'banned', 'Your account is suspended.');
    }
    return signedIn(req, res, account.id);
  }

  async function api(req, res, url) {
    res.setHeader('Cache-Control', 'private, no-store');
    const { pathname: path, searchParams: query } = url;
    const { method } = req;
    const reply = (data) => json(res, 200, attachAvatars(db, data));
    const mutating = method !== 'GET' && method !== 'HEAD';
    if (mutating) access.checkOrigin(req);
    if (db.closed && readers) {
      readers.close();
      readers = undefined;
    }
    await db.ensureReady();
    const ready = installed(db);
    if (path === '/api/health' && !mutating) return json(res, 200, { ok: true, installed: ready });
    if (
      ready &&
      method === 'GET' &&
      /^\/api\/(?:state|topics(?:\/\d+)?|feed|profiles\/\d+(?:\/(?:followers|following))?|my\/reviews|admin\/(?:topics|overview|review))$/.test(
        path,
      ) &&
      parallelReads()
    ) {
      const { status, body } = await readers.read({
        path,
        query: url.search,
        key: sessionDigest(req, access.secure),
      });
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(body);
    }
    if (path === '/api/state' && !mutating) {
      const user = ready ? getUser(db, req, access.secure) : null;
      return reply(state(db, user, access.requiresToken));
    }
    if (!ready && !(['/api/setup', '/api/setup/database'].includes(path) && method === 'POST')) {
      fail(409, 'not_installed', 'Complete the installation first.');
    }
    const ip = clientIp(req, env);
    if (path === '/api/auth/challenge' && method === 'GET') {
      return json(res, 200, guard.challenge(req, res));
    }
    if (
      method === 'POST' &&
      ['/api/register', '/api/login', '/api/setup', '/api/setup/database', '/api/logout'].includes(path)
    ) {
      rate(path + ':' + ip, path === '/api/logout' ? 60 : 15);
      return reply(await auth(req, res, path, await readJson(req)));
    }
    const avatar = avatarPath.exec(path);
    if (avatar && !mutating) return serveAvatar(db, req, res, avatar);
    if (path === '/api/me/avatar' && (method === 'PUT' || method === 'DELETE')) {
      const current = () => getUser(db, req, access.secure);
      const user = current();
      requireUser(user);
      rate('avatar:' + user.id, 12);
      const data = await readJson(req, method === 'PUT' ? 700 * 1024 : 128 * 1024);
      if (current()?.id !== user.id) fail(401, 'unauthorized', 'Please sign in.');
      return json(res, 200, changeAvatar(db, user, method, data));
    }
    const logo = /^\/api\/logo\/([a-f0-9]{64})$/.exec(path);
    if (logo && !mutating) return serveLogo(db, res, logo[1]);
    if (path === '/api/logo' && (method === 'PUT' || method === 'DELETE')) {
      const user = getUser(db, req, access.secure);
      requireAdmin(user);
      rate('logo:' + user.id, 12);
      const data = await readJson(req, method === 'PUT' ? 700 * 1024 : 128 * 1024);
      requireAdmin(getUser(db, req, access.secure));
      if (method === 'PUT') uploadLogo(db, data.dataUrl);
      else db.exec('DELETE FROM site_logo');
      return reply(state(db, user));
    }
    if (path === '/api/media' && method === 'POST') {
      const current = () => getUser(db, req, access.secure);
      rate('media:' + (current()?.id ?? ip), 32);
      return json(res, 200, await media.upload(req, current));
    }
    const file = /^\/api\/media\/([a-f0-9-]{36})$/.exec(path);
    if (file && !mutating)
      return serveAttachment({ db, user: getUser(db, req, access.secure), media }, req, res, file[1]);
    const input = mutating ? await readJson(req) : {};
    const user = getUser(db, req, access.secure);
    if (mutating) rate('write:' + (user?.id ?? ip), 90);
    const invite = /^\/api\/invites(?:\/(\d+))?$/.exec(path);
    if (invite) return json(res, 200, invites(db, user, method, invite[1], input, query));
    const result = forumRoute({ db, user, media }, method, path, query, input);
    return reply(result);
  }
  api.close = () => {
    readers?.close();
    media.close();
  };
  return api;
}
