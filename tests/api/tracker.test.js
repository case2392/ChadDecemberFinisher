// The downloadable blank trackers: generated on request from the live settings and
// activities. What is inside the files is covered by the generators' unit tests; here
// it is the route — headers, file names, and that it follows the organizer's changes.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { CALENDAR, Client, addActivity, at, expectError, expectOk, useTestChallenge } from './helpers.js';

const challenge = useTestChallenge();

const FORMATS = [
  { extension: 'pdf', type: 'application/pdf', magic: '%PDF-' },
  { extension: 'xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', magic: 'PK\u0003\u0004' },
];
// The tests below look for an activity label in the raw bytes of a file and expect the
// same bytes on every request. Both lean on two deliberate properties of the generators:
// nothing in the files is compressed (src/lib/zip-store.js, src/lib/pdf-writer.js) and
// nothing in them depends on the clock.
const latin1 = (bytes) => Buffer.from(bytes).toString('latin1');
const download = (extension, client = new Client()) => client.get(`/api/tracker.${extension}`);

/** The file name the spec asks for: title and subtitle, anything but letters and digits turned into hyphens. */
function expectedFileName(title, subtitle, extension) {
  return `${`${title} ${subtitle} Tracker`.split(/[^A-Za-z0-9]+/).filter(Boolean).join('-')}.${extension}`;
}

describe('tracker downloads', () => {
  for (const { extension, type, magic } of FORMATS) {
    test(`the .${extension} tracker downloads without signing in, as an attachment`, async () => {
      const { settings } = expectOk(await challenge.admin.get('/api/admin/overview'));
      const response = await download(extension);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('Content-Type'), type);
      assert.equal(
        response.headers.get('Content-Disposition'),
        `attachment; filename="${expectedFileName(settings.title, settings.subtitle, extension)}"`,
      );
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
      assert.equal(Number(response.headers.get('Content-Length')), response.body.length);
      assert.equal(latin1(response.body.subarray(0, magic.length)), magic);
      assert.equal(response.body.length > 1000, true);
    });

    test(`the .${extension} tracker is the same whenever it is asked for, until the organizer changes something`, async () => {
      const early = await download(extension, new Client({ now: at('2026-11-20') }));
      const late = await download(extension, new Client({ now: at('2027-01-20') }));
      assert.deepEqual(Buffer.compare(early.body, late.body), 0);
    });
  }

  test('the file name follows the title and subtitle', async (t) => {
    const { settings } = expectOk(await challenge.admin.get('/api/admin/overview'));
    t.after(() => challenge.admin.put('/api/admin/settings', { title: settings.title, subtitle: settings.subtitle }));
    expectOk(await challenge.admin.put('/api/admin/settings', { title: 'Spring  Push & Go!', subtitle: '2027' }));
    for (const { extension } of FORMATS) {
      const response = await download(extension);
      assert.equal(response.headers.get('Content-Disposition'), `attachment; filename="Spring-Push-Go-2027-Tracker.${extension}"`);
    }
  });

  test('the trackers follow the activity list and the dates', async (t) => {
    const before = Object.fromEntries(await Promise.all(FORMATS.map(async ({ extension }) => [extension, (await download(extension)).body])));

    const added = await addActivity(challenge.admin, 'weekly', 'Zebra crossing practice', 4);
    t.after(async () => {
      await challenge.admin.delete(`/api/admin/activities/${added.id}`);
      await challenge.admin.put('/api/admin/settings', { end_date: CALENDAR.end_date });
    });
    const spreadsheet = (await download('xlsx')).body;
    assert.equal(latin1(spreadsheet).includes('Zebra crossing practice'), true);
    assert.equal(latin1(before.xlsx).includes('Zebra crossing practice'), false);
    assert.notDeepEqual(Buffer.compare((await download('pdf')).body, before.pdf), 0);

    // An archived activity leaves the trackers again.
    expectOk(await challenge.admin.patch(`/api/admin/activities/${added.id}`, { archived: true }));
    assert.equal(latin1((await download('xlsx')).body).includes('Zebra crossing practice'), false);
    assert.deepEqual(Buffer.compare((await download('pdf')).body, before.pdf), 0);

    // A shorter challenge makes a different tracker.
    expectOk(await challenge.admin.put('/api/admin/settings', { end_date: '2026-12-14' }));
    for (const { extension } of FORMATS) {
      assert.notDeepEqual(Buffer.compare((await download(extension)).body, before[extension]), 0, extension);
    }
  });

  test('only GET is accepted, and other formats do not exist', async () => {
    expectError(await new Client().post('/api/tracker.pdf'), 405, 'bad_request');
    expectError(await new Client().get('/api/tracker.csv'), 404, 'not_found');
  });
});
