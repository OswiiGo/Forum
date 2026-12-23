import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, owner, member, sampleImage } from './http-fixture.mjs';

test('only administrators can replace the forum logo and reset it without changing site settings', async (t) => {
  const app = await fixture(t);
  const admin = app.client(),
    guest = app.client(),
    user = app.client();
  await admin.post('setup', owner);
  await user.post('register', member);
  const { site } = await admin.patch('settings', { theme: 'midnight', name: 'My community' });
  const logo = { dataUrl: 'data:image/png;base64,' + sampleImage.toString('base64') };
  await guest.put('logo', logo, 401);
  await user.put('logo', logo, 403);
  const { site: branded } = await admin.put('logo', logo);
  assert.match(branded.logoUrl, /^\/api\/logo\/[a-f0-9]{64}$/);
  assert.deepEqual(branded, { ...site, logoUrl: branded.logoUrl });
  await app.restart();
  await user.del('logo', 403);
  await admin.put('logo', { dataUrl: 'data:image/png;base64,AAAA' }, 400);
  assert.deepEqual((await guest.get('state')).site, branded);
  const response = await fetch(app.url + branded.logoUrl);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), sampleImage);
  assert.deepEqual((await admin.del('logo')).site, site);
  assert.equal((await fetch(app.url + branded.logoUrl)).status, 404);
});
