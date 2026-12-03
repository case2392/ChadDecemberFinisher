// Profile photos: a participant adds, changes and removes their own; anyone can see
// them, at an address that carries the photo's version; the organizer can take one
// down; and the server accepts nothing but a small, square, clean JPEG.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import { RATE_LIMITS } from '../../src/lib/limits.js';
import {
  BASE_URL, Client, adminClient, at, expectError, expectOk, getState, idsByTier, joinParticipant, keysIn,
  useTestChallenge,
} from './helpers.js';

const challenge = useTestChallenge();
const NOW = at('2026-12-10');

const fixture = (name) => new Uint8Array(readFileSync(new URL(`../fixtures/avatars/${name}`, import.meta.url)));
const base64 = (bytes) => Buffer.from(bytes).toString('base64');
const PHOTO = fixture('clean-256.jpg');
const OTHER_PHOTO = fixture('clean-256-amber.jpg');

const upload = (client, image, options) => client.put('/api/me/avatar', { image }, options);
const removeOwn = (client) => client.delete('/api/me/avatar');
const urlOf = (id, version) => `/api/avatars/${id}?v=${version}`;

/** A request straight to the server, for answers whose body is not to be read (HEAD). */
const raw = (method, path, headers = {}) => fetch(`${BASE_URL}${path}`, { method, headers: { 'X-Test-Now': NOW, ...headers } });

/** Asserts a refusal of the photo: 400, a sentence, the field "image". Returns the message. */
function refusedPhoto(response) {
  const error = expectError(response, 400, 'bad_request');
  assert.equal(error.field, 'image', JSON.stringify(error));
  return error.message;
}

/** Every avatar_url the API hands out for `person`, by where it appears. */
async function everywhere(person) {
  const admin = await adminClient({ now: NOW });
  const { daily } = idsByTier((await getState(NOW)).activities);
  const signedIn = new Client({ now: NOW });
  return {
    'GET /api/me': expectOk(await person.client.get('/api/me')).user.avatar_url,
    'PATCH /api/me': expectOk(await person.client.patch('/api/me', { goal: 'Photo ready' })).user.avatar_url,
    'PUT /api/checkins/:date': expectOk(await person.client.put('/api/checkins/2026-12-10', { activities: [daily[0]] })).user.avatar_url,
    'POST /api/login': expectOk(await signedIn.post('/api/login', { email: person.email, pin: person.pin })).user.avatar_url,
    'GET /api/state': (await getState(NOW)).leaderboard.find((row) => row.id === person.id).avatar_url,
    'GET /api/users/:id': expectOk(await new Client({ now: NOW }).get(`/api/users/${person.id}`)).user.avatar_url,
    'GET /api/admin/overview': expectOk(await admin.get('/api/admin/overview')).users.find((user) => user.id === person.id).avatar_url,
    'GET /api/admin/users/:id/checkins': expectOk(await admin.get(`/api/admin/users/${person.id}/checkins`)).user.avatar_url,
    'PUT /api/admin/users/:id/checkins/:date':
      expectOk(await admin.put(`/api/admin/users/${person.id}/checkins/2026-12-09`, { activities: [daily[0]] })).user.avatar_url,
  };
}

const allEqual = (urls, expected) => {
  for (const [where, url] of Object.entries(urls)) assert.equal(url, expected, where);
};

describe('adding a photo', () => {
  test('stores it, and every shape of that participant carries its address with version 1', async () => {
    const person = await joinParticipant({ label: 'Photo', now: NOW });
    assert.equal(person.me.user.avatar_url, null, 'nobody has a photo after joining');
    allEqual(await everywhere(person), null);

    const body = expectOk(await upload(person.client, base64(PHOTO)));
    assert.deepEqual(Object.keys(body).sort(), ['checkins', 'ok', 'user'], 'the /api/me body');
    assert.equal(body.user.avatar_url, urlOf(person.id, 1));
    assert.deepEqual(body, expectOk(await person.client.get('/api/me')));
    allEqual(await everywhere(person), urlOf(person.id, 1));
  });

  test('a photo bigger than the ordinary 16 KB request limit allows, as base64, is accepted', async () => {
    const person = await joinParticipant({ label: 'Larger', now: NOW });
    assert.equal(JSON.stringify({ image: base64(PHOTO) }).length > 16 * 1024, true);
    assert.equal(expectOk(await upload(person.client, base64(PHOTO))).user.avatar_url, urlOf(person.id, 1));
  });

  test('a data: URL prefix is tolerated, and a progressive JPEG is accepted', async () => {
    const person = await joinParticipant({ label: 'Prefixed', now: NOW });
    expectOk(await upload(person.client, `data:image/jpeg;base64,${base64(PHOTO)}`));
    const served = await new Client().get(urlOf(person.id, 1));
    assert.deepEqual(served.body, PHOTO, 'stored without the prefix');
    const progressive = fixture('progressive-256.jpg');
    assert.equal(expectOk(await upload(person.client, base64(progressive))).user.avatar_url, urlOf(person.id, 2));
    assert.deepEqual((await new Client().get(urlOf(person.id, 2))).body, progressive);
  });
});

describe('the photo itself', () => {
  test('is served to anyone, byte for byte, with headers that keep it a picture', async () => {
    const person = await joinParticipant({ label: 'Served', now: NOW });
    expectOk(await upload(person.client, base64(PHOTO)));
    const response = await new Client().get(urlOf(person.id, 1));
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, PHOTO);
    const headers = Object.fromEntries(response.headers);
    assert.deepEqual(
      {
        'content-type': headers['content-type'], 'content-length': headers['content-length'], etag: headers.etag,
        'cache-control': headers['cache-control'], 'x-content-type-options': headers['x-content-type-options'],
        'content-security-policy': headers['content-security-policy'],
        'cross-origin-resource-policy': headers['cross-origin-resource-policy'],
      },
      {
        'content-type': 'image/jpeg', 'content-length': String(PHOTO.length), etag: `"avatar-${person.id}-v1"`,
        'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox", 'cross-origin-resource-policy': 'same-origin',
      },
    );
    assert.equal(response.headers.has('set-cookie'), false);
    for (const [name] of response.headers) assert.equal(name.startsWith('access-control-'), false, name);
  });

  test('answers HEAD with the same headers and no body', async () => {
    const person = await joinParticipant({ label: 'Head', now: NOW });
    expectOk(await upload(person.client, base64(PHOTO)));
    const get = await raw('GET', urlOf(person.id, 1));
    const head = await raw('HEAD', urlOf(person.id, 1));
    assert.equal(head.status, 200);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    for (const name of ['content-type', 'content-length', 'etag', 'cache-control', 'x-content-type-options', 'content-security-policy', 'cross-origin-resource-policy']) {
      assert.equal(head.headers.get(name), get.headers.get(name), name);
    }
    assert.equal((await raw('HEAD', '/api/avatars/99999999')).status, 404);
  });

  test('is cached for good only at the address of the current version', async () => {
    const person = await joinParticipant({ label: 'Cached', now: NOW });
    expectOk(await upload(person.client, base64(PHOTO)));
    const visitor = new Client();
    for (const path of [`/api/avatars/${person.id}`, `/api/avatars/${person.id}?v=2`, `/api/avatars/${person.id}?v=01`, `/api/avatars/${person.id}?v=`]) {
      const response = await visitor.get(path);
      assert.deepEqual([response.status, response.headers.get('Cache-Control')], [200, 'no-cache'], path);
      assert.deepEqual(response.body, PHOTO, path);
    }
    // A browser that has the current photo is told so without it being sent again.
    const etag = (await visitor.get(urlOf(person.id, 1))).headers.get('ETag');
    const revalidated = await visitor.get(`/api/avatars/${person.id}`, { headers: { 'If-None-Match': etag } });
    assert.deepEqual([revalidated.status, revalidated.body.length, revalidated.headers.get('ETag')], [304, 0, etag]);
  });

  test('a participant without a photo, or nobody at all, is a JSON 404', async () => {
    const person = await joinParticipant({ label: 'No photo', now: NOW });
    const visitor = new Client();
    for (const path of [urlOf(person.id, 1), `/api/avatars/${person.id}`, '/api/avatars/99999999?v=1']) {
      const response = await visitor.get(path);
      expectError(response, 404, 'not_found');
      assert.equal(response.headers.get('Content-Type'), 'application/json; charset=utf-8');
    }
    for (const path of ['/api/avatars/0', '/api/avatars/abc', '/api/avatars', '/api/avatars/1/2']) {
      expectError(await visitor.get(path), 404, 'not_found');
    }
  });
});

describe('changing and removing a photo', () => {
  test('a new photo gets version 2; the old address now answers no-cache with the new photo', async () => {
    const person = await joinParticipant({ label: 'Changer', now: NOW });
    expectOk(await upload(person.client, base64(PHOTO)));
    const changed = expectOk(await upload(person.client, base64(OTHER_PHOTO)));
    assert.equal(changed.user.avatar_url, urlOf(person.id, 2));
    allEqual(await everywhere(person), urlOf(person.id, 2));

    const visitor = new Client();
    const current = await visitor.get(urlOf(person.id, 2));
    assert.deepEqual([current.body, current.headers.get('Cache-Control'), current.headers.get('ETag')], [OTHER_PHOTO, 'public, max-age=31536000, immutable', `"avatar-${person.id}-v2"`]);
    const old = await visitor.get(urlOf(person.id, 1));
    assert.deepEqual([old.status, old.body, old.headers.get('Cache-Control')], [200, OTHER_PHOTO, 'no-cache']);
  });

  test('removing it takes it off every shape and the address; doing it twice is fine; the next photo continues the count', async () => {
    const person = await joinParticipant({ label: 'Remover', now: NOW });
    expectOk(await upload(person.client, base64(PHOTO)));
    const removed = expectOk(await removeOwn(person.client));
    assert.equal(removed.user.avatar_url, null);
    assert.deepEqual(removed, expectOk(await person.client.get('/api/me')));
    allEqual(await everywhere(person), null);
    expectError(await new Client().get(urlOf(person.id, 1)), 404, 'not_found');
    assert.equal(expectOk(await removeOwn(person.client)).user.avatar_url, null);

    // Version 1 may still sit in a browser's cache as the removed photo, so it is never handed out again.
    assert.equal(expectOk(await upload(person.client, base64(OTHER_PHOTO))).user.avatar_url, urlOf(person.id, 2));
    assert.deepEqual((await new Client().get(urlOf(person.id, 2))).body, OTHER_PHOTO);
  });

  test('removing a photo nobody had is fine too', async () => {
    const person = await joinParticipant({ label: 'Never had', now: NOW });
    assert.equal(expectOk(await removeOwn(person.client)).user.avatar_url, null);
  });
});

describe('what is refused', () => {
  const encoder = new TextEncoder();
  const notJpegs = {
    PNG: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 1, 0, 8, 2, 0, 0, 0],
    GIF: [...encoder.encode('GIF89a'), 0, 1, 0, 1, 0x80, 0, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0x3b],
    WebP: [...encoder.encode('RIFF'), 36, 0, 0, 0, ...encoder.encode('WEBPVP8 '), 24, 0, 0, 0, 0x30, 1, 0, 0x9d, 1, 0x2a],
    SVG: [...encoder.encode('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><script>alert(1)</script></svg>')],
    HTML: [...encoder.encode('<!doctype html><html><body><script>alert(document.cookie)</script></body></html>')],
    'random bytes': Array.from({ length: 5000 }, (_, index) => (index * 7919 + 13) % 256),
  };

  test('a file that is not a JPEG, in words a person understands', async () => {
    const person = await joinParticipant({ label: 'Not JPEG', now: NOW });
    for (const [kind, bytes] of Object.entries(notJpegs)) {
      assert.equal(refusedPhoto(await upload(person.client, base64(new Uint8Array(bytes)))), "That file isn't a photo we can use. Choose a photo and fit it to the circle on the crop screen.", kind);
    }
    assert.equal(expectOk(await person.client.get('/api/me')).user.avatar_url, null, 'nothing was stored');
  });

  test('a damaged or cut-short JPEG, and one with something after its end', async () => {
    const person = await joinParticipant({ label: 'Damaged', now: NOW });
    const damaged = [PHOTO.subarray(0, PHOTO.length / 2), PHOTO.subarray(0, PHOTO.length - 1), new Uint8Array([...PHOTO, ...encoder.encode('<script>')])];
    for (const bytes of damaged) assert.match(refusedPhoto(await upload(person.client, base64(bytes))), /damaged or incomplete/);
  });

  test('text that is not base64, a missing photo, a photo that is not text, and unknown fields', async () => {
    const person = await joinParticipant({ label: 'Garbled', now: NOW });
    for (const image of ['not base64 at all!', '/9j/4AAQ-_', 'data:image/jpeg,/9j/4AAQ']) {
      assert.match(refusedPhoto(await upload(person.client, image)), /didn't come through/, image);
    }
    for (const image of [42, true, ['/9j/'], { data: base64(PHOTO) }]) {
      assert.match(refusedPhoto(await upload(person.client, image)), /didn't come through/, JSON.stringify(image));
    }
    for (const image of ['', null]) assert.equal(refusedPhoto(await upload(person.client, image)), 'Choose a photo first.');
    assert.equal(refusedPhoto(await person.client.put('/api/me/avatar', {})), 'Choose a photo first.');
    const extra = expectError(await person.client.put('/api/me/avatar', { image: base64(PHOTO), user_id: 1 }), 400, 'bad_request');
    assert.equal(extra.field, 'user_id');
  });

  test('a photo with Exif data, sending the person to the crop screen', async () => {
    const person = await joinParticipant({ label: 'Exif', now: NOW });
    assert.match(refusedPhoto(await upload(person.client, base64(fixture('exif-256.jpg')))), /where it was taken.*crop screen/);
  });

  test('a photo that is not square, too small or too large in pixels', async () => {
    const person = await joinParticipant({ label: 'Sizes', now: NOW });
    assert.match(refusedPhoto(await upload(person.client, base64(fixture('wide-320x256.jpg')))), /has to be square/);
    assert.match(refusedPhoto(await upload(person.client, base64(fixture('tiny-32.jpg')))), /too small to fill the circle/);
    assert.match(refusedPhoto(await upload(person.client, base64(fixture('large-600.jpg')))), /at most 512 pixels wide/);
  });

  test('a file of more than 100 KB', async () => {
    const person = await joinParticipant({ label: 'Heavy', now: NOW });
    const heavy = new Uint8Array(100 * 1024 + 1).map((_, index) => index % 251);
    assert.match(refusedPhoto(await upload(person.client, base64(heavy))), /too large/);
  });

  test('a request body over 200 KB, announced or not, is too large; the other routes keep their 16 KB', async () => {
    const person = await joinParticipant({ label: 'Huge', now: NOW });
    const huge = JSON.stringify({ image: 'A'.repeat(200 * 1024) });
    expectError(await person.client.request('PUT', '/api/me/avatar', { body: huge }), 413, 'too_large');
    const streamed = new ReadableStream({
      start(controller) {
        for (let piece = 0; piece < 5; piece++) controller.enqueue(encoder.encode(piece === 0 ? '{"image":"' : 'A'.repeat(50 * 1024)));
        controller.close();
      },
    });
    expectError(await person.client.request('PUT', '/api/me/avatar', { body: streamed }), 413, 'too_large');
    expectError(await person.client.patch('/api/me', { goal: 'x'.repeat(17 * 1024) }), 413, 'too_large');
  });

  test('anything but JSON is refused before it is looked at', async () => {
    const person = await joinParticipant({ label: 'Raw', now: NOW });
    for (const type of ['image/jpeg', 'application/octet-stream', 'multipart/form-data; boundary=x', 'text/plain', null]) {
      expectError(await person.client.request('PUT', '/api/me/avatar', { body: PHOTO, headers: { 'Content-Type': type } }), 415, 'bad_request');
    }
    expectError(await person.client.request('DELETE', '/api/me/avatar', { headers: { 'Content-Type': null } }), 415, 'bad_request');
    assert.equal(expectOk(await person.client.get('/api/me')).user.avatar_url, null);
  });

  test('a request from another site is refused', async () => {
    const person = await joinParticipant({ label: 'Cross site', now: NOW });
    expectError(await upload(person.client, base64(PHOTO), { headers: { Origin: 'https://evil.example' } }), 403, 'forbidden');
    expectError(await person.client.request('DELETE', '/api/me/avatar', { headers: { Origin: 'https://evil.example' } }), 403, 'forbidden');
  });
});

describe('whose photo', () => {
  test('nobody who is signed out can add or remove one', async () => {
    const visitor = new Client({ now: NOW });
    expectError(await upload(visitor, base64(PHOTO)), 401, 'unauthenticated');
    expectError(await removeOwn(visitor), 401, 'unauthenticated');

    // A session that has run out counts as signed out, and the browser is told to drop its cookie.
    const person = await joinParticipant({ label: 'Expired', now: NOW });
    const later = at('2027-03-15');
    const stale = await upload(person.client, base64(PHOTO), { now: later });
    expectError(stale, 401, 'unauthenticated');
    assert.match(stale.headers.get('Set-Cookie'), /^df_session=; .*Max-Age=0/);
  });

  test('the routes only ever touch the photo of the participant who is signed in', async () => {
    const ann = await joinParticipant({ label: 'Ann', now: NOW });
    const ben = await joinParticipant({ label: 'Ben', now: NOW });
    expectOk(await upload(ann.client, base64(PHOTO)));
    expectOk(await upload(ben.client, base64(OTHER_PHOTO)));
    const annBefore = (await getState(NOW)).leaderboard.find((row) => row.id === ann.id).avatar_url;

    // Ben changing and removing his own leaves Ann's alone.
    expectOk(await upload(ben.client, base64(PHOTO)));
    expectOk(await removeOwn(ben.client));
    const after = (await getState(NOW)).leaderboard;
    assert.equal(after.find((row) => row.id === ann.id).avatar_url, annBefore);
    assert.equal(after.find((row) => row.id === ben.id).avatar_url, null);
    assert.deepEqual((await new Client().get(urlOf(ann.id, 1))).body, PHOTO);

    // There is no address that names someone else's photo for writing, and naming them in the body is refused.
    const naming = expectError(await ben.client.put('/api/me/avatar', { image: base64(OTHER_PHOTO), user_id: ann.id }), 400, 'bad_request');
    assert.equal(naming.field, 'user_id');
    for (const method of ['PUT', 'DELETE', 'POST', 'PATCH']) {
      const response = await ben.client.request(method, `/api/avatars/${ann.id}`, { json: { image: base64(OTHER_PHOTO) } });
      expectError(response, 405, 'bad_request');
      assert.equal(response.headers.get('Allow'), 'GET, HEAD');
      expectError(await ben.client.request(method, `/api/users/${ann.id}/avatar`, { json: { image: base64(OTHER_PHOTO) } }), 404, 'not_found');
      expectError(await ben.client.request(method, `/api/me/avatar/${ann.id}`, { json: { image: base64(OTHER_PHOTO) } }), 404, 'not_found');
    }
    expectError(await ben.client.delete(`/api/admin/users/${ann.id}/avatar`), 401, 'unauthenticated');
    assert.deepEqual((await new Client().get(urlOf(ann.id, 1))).body, PHOTO, "Ann's photo is untouched");
    assert.equal(expectOk(await ann.client.get('/api/me')).user.avatar_url, urlOf(ann.id, 1));
  });
});

describe('the upload limit', () => {
  test(`is ${RATE_LIMITS.avatar.max} photos an hour from one address; refused ones do not count`, async () => {
    const ip = '203.0.113.77';
    const hour = at('2026-12-11', '09:05');
    const person = await joinParticipant({ label: 'Busy', now: NOW });
    const fromHere = new Client({ ip, now: hour });
    fromHere.cookies = person.client.cookies;

    refusedPhoto(await upload(fromHere, base64(fixture('tiny-32.jpg'))));
    for (let count = 1; count <= RATE_LIMITS.avatar.max; count++) {
      assert.equal(expectOk(await upload(fromHere, base64(PHOTO))).user.avatar_url, urlOf(person.id, count), `upload ${count}`);
    }
    const limited = await upload(fromHere, base64(PHOTO));
    assert.match(expectError(limited, 429, 'rate_limited').message, /Too many attempts/);
    assert.equal(Number(limited.headers.get('Retry-After')) > 0, true);
    assert.equal(expectOk(await person.client.get('/api/me')).user.avatar_url, urlOf(person.id, RATE_LIMITS.avatar.max), 'the refused one was not stored');

    // Removing is not limited; another address, or the next hour, may upload again.
    expectOk(await removeOwn(fromHere));
    const elsewhere = new Client({ now: hour });
    elsewhere.cookies = person.client.cookies;
    expectOk(await upload(elsewhere, base64(PHOTO)));
    expectOk(await upload(fromHere, base64(PHOTO), { now: at('2026-12-11', '10:05') }));
  });
});

describe('the organizer', () => {
  test('can take a photo down; the participant can add another, which gets a new address', async () => {
    const person = await joinParticipant({ label: 'Moderated', now: NOW });
    expectOk(await upload(person.client, base64(PHOTO)));
    const admin = await adminClient({ now: NOW });
    const overview = expectOk(await admin.delete(`/api/admin/users/${person.id}/avatar`));
    assert.deepEqual(Object.keys(overview).sort(), ['activities', 'admin_password_source', 'ok', 'phase', 'push', 'scoring', 'settings', 'stats', 'users']);
    assert.equal(overview.users.find((user) => user.id === person.id).avatar_url, null);
    allEqual(await everywhere(person), null);
    expectError(await new Client().get(urlOf(person.id, 1)), 404, 'not_found');

    // Taking down a photo that is not there changes nothing; an unknown participant is a 404.
    expectOk(await admin.delete(`/api/admin/users/${person.id}/avatar`));
    expectError(await admin.delete('/api/admin/users/99999999/avatar'), 404, 'not_found');
    assert.equal(expectOk(await upload(person.client, base64(OTHER_PHOTO))).user.avatar_url, urlOf(person.id, 2));
  });

  test('removing a participant removes their photo', async () => {
    const person = await joinParticipant({ label: 'Leaving', now: NOW });
    expectOk(await upload(person.client, base64(PHOTO)));
    expectOk(await challenge.admin.delete(`/api/admin/users/${person.id}`));
    for (const path of [urlOf(person.id, 1), `/api/avatars/${person.id}`]) expectError(await new Client().get(path), 404, 'not_found');
    expectError(await upload(person.client, base64(PHOTO)), 401, 'unauthenticated');
  });

  test('resetting check-ins keeps the photos; resetting participants removes them all', async () => {
    const people = [await joinParticipant({ label: 'Kept', now: NOW }), await joinParticipant({ label: 'Kept too', now: NOW })];
    for (const person of people) expectOk(await upload(person.client, base64(PHOTO)));

    const cleared = expectOk(await challenge.admin.post('/api/admin/reset', { scope: 'checkins', confirm: 'RESET' }));
    for (const person of people) {
      assert.equal(cleared.users.find((user) => user.id === person.id).avatar_url, urlOf(person.id, 1));
      assert.deepEqual((await new Client().get(urlOf(person.id, 1))).body, PHOTO);
    }

    const emptied = expectOk(await challenge.admin.post('/api/admin/reset', { scope: 'participants', confirm: 'RESET' }));
    assert.deepEqual(emptied.users, []);
    for (const person of people) expectError(await new Client().get(`/api/avatars/${person.id}`), 404, 'not_found');
  });
});

describe('payloads', () => {
  test('never carry a photo itself, only its address', async () => {
    const person = await joinParticipant({ label: 'Lean', now: NOW });
    const uploaded = expectOk(await upload(person.client, base64(PHOTO)));
    const admin = await adminClient({ now: NOW });
    const { daily } = idsByTier((await getState(NOW)).activities);
    const bodies = {
      'PUT /api/me/avatar': uploaded,
      'GET /api/me': expectOk(await person.client.get('/api/me')),
      'PUT /api/checkins/:date': expectOk(await person.client.put('/api/checkins/2026-12-10', { activities: [daily[0]] })),
      'GET /api/state': await getState(NOW),
      'GET /api/users/:id': expectOk(await new Client().get(`/api/users/${person.id}`)),
      'GET /api/admin/overview': expectOk(await admin.get('/api/admin/overview')),
      'GET /api/admin/users/:id/checkins': expectOk(await admin.get(`/api/admin/users/${person.id}/checkins`)),
      'DELETE /api/me/avatar': expectOk(await removeOwn(person.client)),
    };
    const photoText = base64(PHOTO);
    for (const [where, body] of Object.entries(bodies)) {
      const keys = keysIn(body);
      for (const key of ['data', 'bytes', 'image', 'avatar', 'version']) assert.equal(keys.has(key), false, `"${key}" in ${where}`);
      const text = JSON.stringify(body);
      for (let start = 0; start < photoText.length - 64; start += 4096) {
        assert.equal(text.includes(photoText.slice(start, start + 64)), false, `${where} carries part of the photo`);
      }
    }
  });
});
