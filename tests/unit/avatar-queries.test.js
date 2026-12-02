// What the requests that show people cost the database, now that every participant
// shape carries the address of their photo. The route handlers run here on the
// SQLite stand-in for D1, which records each statement: the photo versions have to
// come from one small query per request, however many members there are, and no
// statement may read a photo except the one that sends it.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import { hashToken } from '../../src/crypto.js';
import { deleteUserAvatar, getOverview, getUserCheckins } from '../../src/routes/admin.js';
import { deleteAvatar, getMe, putAvatar, putCheckin } from '../../src/routes/participant.js';
import { getAvatar, getProfile, getState } from '../../src/routes/public.js';
import { NEEDS_SQLITE, SqliteD1 } from './sqlite-d1.js';

const NOW = '2026-12-10T18:00:00.000Z';
const PHOTO = readFileSync(new URL('../fixtures/avatars/clean-256.jpg', import.meta.url)).toString('base64');
const TOKEN = 'a-test-session-token';
const COOKIE = `df_session=${TOKEN}`;
const REMOVED_PHOTO_ID = 2;
const READS = /^\s*(SELECT|WITH)\b/i;

let isolates = 0;

/**
 * A challenge with `members` participants. Every third one from the third on has a
 * photo (at version 1 + their id % 4), the second had one and removed it, and the
 * first is signed in.
 */
async function challengeWith(members) {
  const db = new SqliteD1();
  await (await import(`../../src/schema.js?isolate=${++isolates}`)).ensureSchema(db, NOW);
  const photos = new Map();
  for (let id = 1; id <= members; id++) {
    db.exec(`INSERT INTO users (name, name_key, email, email_key, pin_hash, pin_salt, created_at, points, days)
             VALUES ('Member ${id}', 'member ${id}', 'm${id}@example.com', 'm${id}@example.com', 'h', 's', '2026-12-01T12:00:00.000Z', ${id}, 1)`);
    if (id >= 3 && id % 3 === 0) photos.set(id, 1 + (id % 4));
  }
  const insertPhoto = db.connection.prepare('INSERT INTO avatars (user_id, version, bytes, data, updated_at) VALUES (?, ?, ?, ?, ?)');
  for (const [id, version] of photos) insertPhoto.run(id, version, Buffer.from(PHOTO, 'base64').length, PHOTO, NOW);
  insertPhoto.run(REMOVED_PHOTO_ID, 3, 0, '', NOW);
  db.connection.prepare("INSERT INTO sessions (token_hash, kind, user_id, created_at, expires_at) VALUES (?, 'user', 1, ?, '2027-03-01T00:00:00.000Z')")
    .run(await hashToken(TOKEN), NOW);
  db.statements.length = 0;
  return { db, photos };
}

function contextFor(db, path, { method = 'GET', headers = {}, body } = {}) {
  const url = new URL(`https://decemberfinisher.test${path}`);
  const request = new Request(url, { method, headers, body });
  return { db, request, url, now: Date.parse(NOW), nowIso: NOW, secure: true, pepper: '', clientKey: 'local' };
}

/** Runs one handler and returns its JSON body and the statements it ran. */
async function run(db, handler, path, params = {}, options = {}) {
  db.statements.length = 0;
  const response = await handler(contextFor(db, path, options), params);
  const statements = [...db.statements];
  return { body: await response.json(), statements };
}

const avatarStatements = (statements) => statements.filter((sql) => /\bavatars\b/.test(sql));
const photoReads = (statements) => statements.filter((sql) => READS.test(sql) && /\bdata\b/.test(sql));

const PAYLOADS = {
  'GET /api/state': [getState, '/api/state'],
  'GET /api/users/:id': [getProfile, '/api/users/3', { id: 3 }],
  'GET /api/me': [getMe, '/api/me', {}, { headers: { Cookie: COOKIE } }],
  'PUT /api/checkins/:date': [putCheckin, '/api/checkins/2026-12-10', { date: '2026-12-10' }, {
    method: 'PUT', headers: { Cookie: COOKIE, 'Content-Type': 'application/json' }, body: JSON.stringify({ activities: [1] }),
  }],
  'GET /api/admin/overview': [getOverview, '/api/admin/overview'],
  'GET /api/admin/users/:id/checkins': [getUserCheckins, '/api/admin/users/3/checkins', { id: 3 }],
};

describe('the photo versions of a payload', NEEDS_SQLITE, () => {
  test('come from one query per request, the same with 4 members as with 60', async () => {
    const small = await challengeWith(4);
    const large = await challengeWith(60);
    for (const [name, [handler, path, params, options]] of Object.entries(PAYLOADS)) {
      const few = await run(small.db, handler, path, params, options);
      const many = await run(large.db, handler, path, params, options);
      assert.equal(few.body.ok, true, `${name}: ${JSON.stringify(few.body)}`);
      assert.equal(many.statements.length, few.statements.length, `${name} runs as many statements for 60 members as for 4`);
      assert.equal(avatarStatements(many.statements).length, 1, `${name} asks for photo versions once`);
    }
  });

  test('are read without the photo, and no payload carries it', async () => {
    const { db } = await challengeWith(12);
    for (const [name, [handler, path, params, options]] of Object.entries(PAYLOADS)) {
      const { body, statements } = await run(db, handler, path, params, options);
      assert.deepEqual(photoReads(statements), [], name);
      assert.equal(JSON.stringify(body).includes(PHOTO.slice(0, 40)), false, name);
    }
  });

  test('give everyone with a photo its address and version, and everyone else null', async () => {
    const { db, photos } = await challengeWith(12);
    const expected = (id) => (photos.has(id) ? `/api/avatars/${id}?v=${photos.get(id)}` : null);
    const { body: state } = await run(db, getState, '/api/state');
    assert.equal(state.leaderboard.length, 12);
    for (const row of state.leaderboard) assert.equal(row.avatar_url, expected(row.id), row.name);
    assert.equal(state.leaderboard.find((row) => row.id === REMOVED_PHOTO_ID).avatar_url, null, 'a removed photo has no address');
    const { body: overview } = await run(db, getOverview, '/api/admin/overview');
    for (const user of overview.users) assert.equal(user.avatar_url, expected(user.id), user.name);
    assert.equal((await run(db, getProfile, '/api/users/6', { id: 6 })).body.user.avatar_url, expected(6));
    assert.equal((await run(db, getUserCheckins, '/api/admin/users/2/checkins', { id: 2 })).body.user.avatar_url, null);
  });
});

describe('changing a photo', NEEDS_SQLITE, () => {
  test('stores it and answers with the /api/me body without reading it back', async () => {
    const { db } = await challengeWith(5);
    const upload = await run(db, putAvatar, '/api/me/avatar', {}, {
      method: 'PUT', headers: { Cookie: COOKIE, 'Content-Type': 'application/json' }, body: JSON.stringify({ image: PHOTO }),
    });
    assert.equal(upload.body.user.avatar_url, '/api/avatars/1?v=1');
    assert.deepEqual(photoReads(upload.statements), []);
    assert.deepEqual(db.rows('SELECT user_id, version, bytes, data FROM avatars WHERE user_id = 1'), [
      { user_id: 1, version: 1, bytes: Buffer.from(PHOTO, 'base64').length, data: PHOTO },
    ]);

    const removed = await run(db, deleteAvatar, '/api/me/avatar', {}, { method: 'DELETE', headers: { Cookie: COOKIE } });
    assert.equal(removed.body.user.avatar_url, null);
    assert.deepEqual(photoReads(removed.statements), []);
    const moderated = await run(db, deleteUserAvatar, '/api/admin/users/3/avatar', { id: 3 }, { method: 'DELETE' });
    assert.equal(moderated.body.users.find((user) => user.id === 3).avatar_url, null);
    assert.deepEqual(photoReads(moderated.statements), []);
  });
});

describe('sending a photo', NEEDS_SQLITE, () => {
  test('reads it once for GET, and not at all for HEAD or a browser whose copy is current', async () => {
    const { db } = await challengeWith(3);
    const send = async (method, headers = {}) => {
      db.statements.length = 0;
      const response = await getAvatar(contextFor(db, '/api/avatars/3?v=1', { method, headers }), { id: 3 });
      return { response, reads: photoReads(db.statements), statements: db.statements.length };
    };
    const get = await send('GET');
    assert.deepEqual([get.response.status, get.reads.length, get.statements], [200, 1, 1]);
    assert.equal(Buffer.from(await get.response.arrayBuffer()).toString('base64'), PHOTO);

    const head = await send('HEAD');
    assert.deepEqual([head.response.status, head.reads.length, head.statements], [200, 0, 1]);
    const current = await send('GET', { 'If-None-Match': get.response.headers.get('ETag') });
    assert.deepEqual([current.response.status, current.reads.length, current.statements], [304, 0, 1]);
    const stale = await send('GET', { 'If-None-Match': '"avatar-3-v0"' });
    assert.deepEqual([stale.response.status, stale.reads.length], [200, 1]);
  });
});
