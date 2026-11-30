// Uploading a finished tracker, the limits on it, and getting the very same bytes back
// through the organizer's download.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, test } from 'node:test';

import {
  MAX_TOTAL_UPLOAD_BYTES, MAX_UPLOAD_BYTES, MAX_UPLOADS_PER_USER, UPLOAD_CHUNK_BYTES, ALLOWED_EXTENSIONS,
} from '../../src/lib/uploads.js';
import {
  Client, addMinutes, at, expectError, expectOk, joinParticipant, useTestChallenge,
} from './helpers.js';
import { RATE_LIMITS } from '../../src/lib/limits.js';

const challenge = useTestChallenge();
const NOW = at('2026-12-10');

const overview = async () => expectOk(await challenge.admin.get('/api/admin/overview'));
const downloadAsAdmin = (id) => challenge.admin.get(`/api/admin/uploads/${id}`);
const sameBytes = (actual, expected) => Buffer.compare(Buffer.from(actual), Buffer.from(expected)) === 0;

/** A body that arrives in pieces without announcing its length, like a chunked upload. */
function streamed(bytes, pieceSize = 64 * 1024) {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(offset, offset + pieceSize));
      offset += pieceSize;
      return undefined;
    },
  });
}

describe('uploading a tracker', () => {
  test('the limits are published with the public state, so the app can explain a refusal before sending', async () => {
    const { upload_limits: limits } = expectOk(await new Client().get('/api/state'));
    assert.deepEqual(limits, { max_bytes: MAX_UPLOAD_BYTES, max_files: MAX_UPLOADS_PER_USER, extensions: ALLOWED_EXTENSIONS });
  });

  test('stores the file and lists it on /api/me, newest first', async () => {
    const { client } = await joinParticipant({ label: 'Uploader', now: NOW });
    const first = expectOk(await client.upload('Sam - December Finisher 2026.pdf', randomBytes(1200)));
    assert.deepEqual(Object.keys(first).sort(), ['checkins', 'ok', 'uploads', 'user']);
    assert.deepEqual(first.uploads, [
      { id: first.uploads[0].id, filename: 'Sam - December Finisher 2026.pdf', size: 1200, created_at: NOW },
    ]);

    const later = addMinutes(NOW, 5);
    const second = expectOk(await client.upload('photo.JPG', randomBytes(300), { now: later }));
    assert.deepEqual(second.uploads.map((upload) => [upload.filename, upload.size, upload.created_at]), [
      ['photo.JPG', 300, later],
      ['Sam - December Finisher 2026.pdf', 1200, NOW],
    ]);
    assert.deepEqual(expectOk(await client.get('/api/me')).uploads, second.uploads);
  });

  test('needs a participant session and a raw file body', async () => {
    const file = randomBytes(100);
    expectError(await new Client().upload('tracker.pdf', file), 401, 'unauthenticated');
    expectError(await challenge.admin.upload('tracker.pdf', file), 401, 'unauthenticated');

    const { client } = await joinParticipant({ label: 'Typed' });
    for (const type of ['application/json', 'multipart/form-data; boundary=x', 'application/pdf', null]) {
      expectError(await client.upload('tracker.pdf', file, { headers: { 'Content-Type': type } }), 415, 'bad_request');
    }
    expectError(await client.upload('tracker.pdf', file, { headers: { Origin: 'https://evil.example' } }), 403, 'forbidden');
    assert.deepEqual(expectOk(await client.get('/api/me')).uploads, []);
  });

  test('accepts the listed file types only', async () => {
    const { client } = await joinParticipant({ label: 'Picky' });
    for (const name of ['tracker.exe', 'tracker.html', 'tracker.svg', 'tracker.pdf.js', 'tracker', '.pdf', '']) {
      const error = expectError(await client.upload(name, randomBytes(50)), 400, 'bad_request');
      assert.equal(error.field, 'name', name);
    }
    const unnamed = await client.request('PUT', '/api/uploads', {
      body: randomBytes(50), headers: { 'Content-Type': 'application/octet-stream' },
    });
    assert.equal(expectError(unnamed, 400, 'bad_request').field, 'name');
    assert.deepEqual(expectOk(await client.get('/api/me')).uploads, []);

    // Every listed type is welcome, in capitals too; five files is the most one person can keep.
    assert.equal(ALLOWED_EXTENSIONS.length > MAX_UPLOADS_PER_USER, true);
    let names = [];
    for (const [index, extension] of ALLOWED_EXTENSIONS.entries()) {
      const name = index % 2 === 0 ? `file.${extension}` : `FILE.${extension.toUpperCase()}`;
      const me = expectOk(await client.upload(name, randomBytes(20)));
      names = me.uploads.map((upload) => upload.filename);
      assert.equal(names.includes(name), true, name);
      if (names.length === MAX_UPLOADS_PER_USER) {
        for (const upload of me.uploads) expectOk(await client.delete(`/api/uploads/${upload.id}`));
      }
    }
  });

  test('stores a safe file name: no folders, no control characters, at most 120 characters', async () => {
    const { client } = await joinParticipant({ label: 'Namer' });
    const cases = [
      ['C:\\Users\\sam\\Desktop\\my tracker.pdf', 'my tracker.pdf'],
      ['../../etc/passwd.csv', 'passwd.csv'],
      ['line\nbreak\u0000.png', 'line break.png'],
      [`${'long'.repeat(60)}.xlsx`, `${'long'.repeat(60).slice(0, 115)}.xlsx`],
      ['Zoë – “final” tracker.numbers', 'Zoë – “final” tracker.numbers'],
    ];
    for (const [sent, stored] of cases) {
      const me = expectOk(await client.upload(sent, randomBytes(10)));
      assert.equal(me.uploads[0].filename, stored);
    }
  });

  test('refuses an empty file and anything over 5 MB', async () => {
    const { client } = await joinParticipant({ label: 'Sizer' });
    const storedBefore = (await overview()).storage.upload_bytes;
    assert.equal(expectError(await client.upload('empty.pdf', new Uint8Array(0)), 400, 'bad_request').field, 'file');

    const tooBig = randomBytes(MAX_UPLOAD_BYTES + 1);
    const announced = expectError(await client.upload('big.pdf', tooBig), 413, 'too_large');
    assert.match(announced.message, /5 MB/);
    // The limit also holds when the size is not announced up front.
    expectError(await client.upload('big.pdf', streamed(tooBig)), 413, 'too_large');
    assert.deepEqual(expectOk(await client.get('/api/me')).uploads, []);
    assert.equal((await overview()).storage.upload_bytes, storedBefore);

    const single = expectOk(await client.upload('one-byte.csv', Uint8Array.of(65)));
    assert.equal(single.uploads[0].size, 1);
    assert.equal(sameBytes((await downloadAsAdmin(single.uploads[0].id)).body, Uint8Array.of(65)), true);
  });

  test('is possible before the kickoff and after the end', async () => {
    for (const now of [at('2026-11-20'), at('2027-01-20')]) {
      const { client } = await joinParticipant({ label: 'Anytime', now });
      assert.equal(expectOk(await client.upload('tracker.pdf', randomBytes(64))).uploads[0].created_at, now);
    }
  });

  test('keeps at most five files per participant until one is deleted', async () => {
    const { client } = await joinParticipant({ label: 'Collector' });
    let me;
    for (let number = 1; number <= MAX_UPLOADS_PER_USER; number++) {
      me = expectOk(await client.upload(`tracker-${number}.pdf`, randomBytes(100)));
    }
    assert.equal(me.uploads.length, MAX_UPLOADS_PER_USER);
    assert.match(expectError(await client.upload('one-too-many.pdf', randomBytes(100)), 409, 'conflict').message, /[Dd]elete one/);

    expectOk(await client.delete(`/api/uploads/${me.uploads[0].id}`));
    const after = expectOk(await client.upload('replacement.pdf', randomBytes(100)));
    assert.equal(after.uploads.length, MAX_UPLOADS_PER_USER);
    assert.equal(after.uploads[0].filename, 'replacement.pdf');
  });

  test('two uploads racing for the last place cannot both get it', async () => {
    const { client } = await joinParticipant({ label: 'Hasty' });
    for (let number = 1; number < MAX_UPLOADS_PER_USER; number++) {
      expectOk(await client.upload(`tracker-${number}.pdf`, randomBytes(100)));
    }
    const outcomes = await Promise.all([
      client.upload('racer-a.pdf', randomBytes(UPLOAD_CHUNK_BYTES + 10)),
      client.upload('racer-b.pdf', randomBytes(UPLOAD_CHUNK_BYTES + 10)),
    ]);
    assert.deepEqual(outcomes.map((response) => response.status).sort(), [200, 409]);
    expectError(outcomes.find((response) => response.status === 409), 409, 'conflict');

    const { uploads } = expectOk(await client.get('/api/me'));
    assert.equal(uploads.length, MAX_UPLOADS_PER_USER);
    assert.equal(uploads.filter((upload) => upload.filename.startsWith('racer-')).length, 1);
    // The one that lost left nothing behind.
    const stored = (await overview()).uploads.filter((upload) => uploads.some((mine) => mine.id === upload.id));
    assert.equal(stored.length, MAX_UPLOADS_PER_USER);
  });

  test('is limited per hour from one address', async () => {
    const ip = '203.0.113.30';
    const hour = '2026-12-13T18:00:00.000Z';
    const people = [];
    for (let count = 0; count < 5; count++) people.push(await joinParticipant({ label: 'Busy', now: hour }));
    for (const person of people) person.client.ip = ip;

    for (let number = 0; number < RATE_LIMITS.uploads.max; number++) {
      const person = people[number % people.length];
      expectOk(await person.client.upload(`file-${number}.pdf`, randomBytes(10)));
      expectOk(await person.client.delete(`/api/uploads/${expectOk(await person.client.get('/api/me')).uploads[0].id}`));
    }
    const refused = await people[0].client.upload('one-too-many.pdf', randomBytes(10), { now: addMinutes(hour, 45) });
    expectError(refused, 429, 'rate_limited');
    assert.equal(refused.headers.get('Retry-After'), String(15 * 60));
    expectOk(await people[0].client.upload('next-hour.pdf', randomBytes(10), { now: addMinutes(hour, 60) }));
  });
});

describe('downloading as the organizer', () => {
  test('a 5 MB file comes back byte for byte, as a download', async () => {
    const file = randomBytes(MAX_UPLOAD_BYTES);
    const { client, name } = await joinParticipant({ label: 'Heavy' });
    const me = expectOk(await client.upload(`${name} - December Finisher 2026.pdf`, file));
    const [upload] = me.uploads;
    assert.equal(upload.size, MAX_UPLOAD_BYTES);

    const response = await downloadAsAdmin(upload.id);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'application/octet-stream');
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(response.headers.get('Content-Length'), String(MAX_UPLOAD_BYTES));
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(
      response.headers.get('Content-Disposition'),
      `attachment; filename="${upload.filename}"; filename*=UTF-8''${encodeURIComponent(upload.filename)}`,
    );
    assert.equal(sameBytes(response.body, file), true);
  });

  test('files of every awkward size come back intact, including an unannounced upload', async () => {
    const sizes = [UPLOAD_CHUNK_BYTES - 1, UPLOAD_CHUNK_BYTES, UPLOAD_CHUNK_BYTES + 1, 4 * UPLOAD_CHUNK_BYTES, 4 * UPLOAD_CHUNK_BYTES + 3];
    const { client } = await joinParticipant({ label: 'Edges' });
    for (const [index, size] of sizes.entries()) {
      const file = randomBytes(size);
      const body = index % 2 === 0 ? file : streamed(file, 100_000);
      const [upload] = expectOk(await client.upload(`size-${size}.png`, body)).uploads;
      assert.equal(upload.size, size);
      const response = await downloadAsAdmin(upload.id);
      assert.equal(response.headers.get('Content-Length'), String(size));
      assert.equal(sameBytes(response.body, file), true, `size ${size}`);
    }
    // Bytes that are not text survive too: every value from 0 to 255.
    const allBytes = Uint8Array.from({ length: 256 }, (_, value) => value);
    expectOk(await client.delete(`/api/uploads/${expectOk(await client.get('/api/me')).uploads[0].id}`));
    const [upload] = expectOk(await client.upload('all-bytes.xls', allBytes)).uploads;
    assert.equal(sameBytes((await downloadAsAdmin(upload.id)).body, allBytes), true);
  });

  test('a file name with accents and quotes travels in the RFC 5987 form', async () => {
    const { client } = await joinParticipant({ label: 'Accent' });
    const [upload] = expectOk(await client.upload('Zoë "the best" tracker.pdf', randomBytes(30))).uploads;
    const header = (await downloadAsAdmin(upload.id)).headers.get('Content-Disposition');
    assert.equal(header, 'attachment; filename="Zo_ _the best_ tracker.pdf"; filename*=UTF-8\'\'Zo%C3%AB%20%22the%20best%22%20tracker.pdf');
  });

  test('is for the organizer only', async () => {
    const { client } = await joinParticipant({ label: 'Curious' });
    const [upload] = expectOk(await client.upload('mine.pdf', randomBytes(30))).uploads;
    expectError(await client.get(`/api/admin/uploads/${upload.id}`), 401, 'unauthenticated');
    expectError(await new Client().get(`/api/admin/uploads/${upload.id}`), 401, 'unauthenticated');
    expectError(await client.delete(`/api/admin/uploads/${upload.id}`), 401, 'unauthenticated');
    expectError(await downloadAsAdmin(99999999), 404, 'not_found');
  });
});

describe('deleting uploads', () => {
  test('a participant can delete their own files and nobody else\'s', async () => {
    const owner = await joinParticipant({ label: 'Owner' });
    const other = await joinParticipant({ label: 'Other' });
    const [upload] = expectOk(await owner.client.upload('mine.pdf', randomBytes(30))).uploads;

    expectError(await other.client.delete(`/api/uploads/${upload.id}`), 404, 'not_found');
    expectError(await new Client().delete(`/api/uploads/${upload.id}`), 401, 'unauthenticated');
    expectError(await owner.client.delete('/api/uploads/99999999'), 404, 'not_found');
    assert.equal((await downloadAsAdmin(upload.id)).status, 200);

    const me = expectOk(await owner.client.delete(`/api/uploads/${upload.id}`));
    assert.deepEqual(Object.keys(me).sort(), ['checkins', 'ok', 'uploads', 'user']);
    assert.deepEqual(me.uploads, []);
    expectError(await downloadAsAdmin(upload.id), 404, 'not_found');
    expectError(await owner.client.delete(`/api/uploads/${upload.id}`), 404, 'not_found');
  });

  test('the organizer sees every file with its owner and the space used, and can delete any', async () => {
    const before = await overview();
    const first = await joinParticipant({ label: 'First' });
    const second = await joinParticipant({ label: 'Second' });
    const [older] = expectOk(await first.client.upload('older.pdf', randomBytes(1000), { now: NOW })).uploads;
    const [newer] = expectOk(await second.client.upload('newer.xlsx', randomBytes(500), { now: addMinutes(NOW, 1) })).uploads;

    const listed = await overview();
    const mine = listed.uploads.filter((upload) => upload.id === newer.id || upload.id === older.id);
    assert.deepEqual(mine, [
      { id: newer.id, user_id: second.id, user_name: second.name, filename: 'newer.xlsx', size: 500, created_at: addMinutes(NOW, 1) },
      { id: older.id, user_id: first.id, user_name: first.name, filename: 'older.pdf', size: 1000, created_at: NOW },
    ]);
    const times = listed.uploads.map((upload) => upload.created_at);
    assert.deepEqual(times, [...times].sort().reverse(), 'newest first');
    assert.deepEqual(listed.storage, { upload_bytes: before.storage.upload_bytes + 1500, upload_limit_bytes: MAX_TOTAL_UPLOAD_BYTES });
    assert.equal(listed.users.find((user) => user.id === first.id).upload_count, 1);
    const detail = expectOk(await challenge.admin.get(`/api/admin/users/${first.id}/checkins`));
    assert.deepEqual(detail.uploads, [{ id: older.id, filename: 'older.pdf', size: 1000, created_at: NOW }]);

    const afterDelete = expectOk(await challenge.admin.delete(`/api/admin/uploads/${older.id}`));
    assert.equal(afterDelete.uploads.some((upload) => upload.id === older.id), false);
    assert.equal(afterDelete.storage.upload_bytes, before.storage.upload_bytes + 500);
    assert.equal(afterDelete.users.find((user) => user.id === first.id).upload_count, 0);
    assert.deepEqual(expectOk(await first.client.get('/api/me')).uploads, []);
    expectError(await challenge.admin.delete(`/api/admin/uploads/${older.id}`), 404, 'not_found');
  });

  test('removing a participant removes their files', async () => {
    const leaver = await joinParticipant({ label: 'Leaver' });
    const stayer = await joinParticipant({ label: 'Stayer' });
    const [gone] = expectOk(await leaver.client.upload('gone.pdf', randomBytes(2 * UPLOAD_CHUNK_BYTES))).uploads;
    const [kept] = expectOk(await stayer.client.upload('kept.pdf', randomBytes(100))).uploads;
    const before = await overview();

    const after = expectOk(await challenge.admin.delete(`/api/admin/users/${leaver.id}`));
    assert.equal(after.uploads.some((upload) => upload.id === gone.id), false);
    assert.equal(after.uploads.some((upload) => upload.id === kept.id), true);
    assert.equal(after.storage.upload_bytes, before.storage.upload_bytes - 2 * UPLOAD_CHUNK_BYTES);
    expectError(await downloadAsAdmin(gone.id), 404, 'not_found');
    assert.equal((await downloadAsAdmin(kept.id)).status, 200);
  });
});

describe('the shared storage', () => {
  test('holds 300 MB in total; after that uploads wait until the organizer makes room', async () => {
    // Start from empty, then fill the space exactly: twelve people with five 5 MB files each.
    expectOk(await challenge.admin.post('/api/admin/reset', { scope: 'participants', confirm: 'RESET' }));
    const file = randomBytes(MAX_UPLOAD_BYTES);
    const filesNeeded = MAX_TOTAL_UPLOAD_BYTES / MAX_UPLOAD_BYTES;
    let lastPerson;
    for (let stored = 0; stored < filesNeeded; stored++) {
      if (stored % MAX_UPLOADS_PER_USER === 0) lastPerson = await joinParticipant({ label: 'Filler' });
      expectOk(await lastPerson.client.upload(`full-${stored}.jpg`, file));
    }
    const full = await overview();
    assert.deepEqual(full.storage, { upload_bytes: MAX_TOTAL_UPLOAD_BYTES, upload_limit_bytes: MAX_TOTAL_UPLOAD_BYTES });
    assert.equal(full.uploads.length, filesNeeded);

    const newcomer = await joinParticipant({ label: 'Newcomer' });
    const refused = expectError(await newcomer.client.upload('one-byte.pdf', Uint8Array.of(1)), 409, 'conflict');
    assert.match(refused.message, /organizer/);
    assert.deepEqual(expectOk(await newcomer.client.get('/api/me')).uploads, []);

    // Deleting one file makes room for another.
    expectOk(await challenge.admin.delete(`/api/admin/uploads/${full.uploads[0].id}`));
    expectOk(await newcomer.client.upload('fits-now.pdf', file));
    expectError(await newcomer.client.upload('one-byte.pdf', Uint8Array.of(1)), 409, 'conflict');
    // The last file in still reads back intact from a full store.
    const latest = (await overview()).uploads[0];
    assert.equal(latest.filename, 'fits-now.pdf');
    assert.equal(sameBytes((await downloadAsAdmin(latest.id)).body, file), true);
  });
});
