// A deployment whose ADMIN_PASSWORD secret was never set. The runner starts a second
// server without one for this file: the public site works, and the organizer gate
// explains what to do instead of showing a bare error.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { DESKTOP, at, launchBrowser, openSite } from './helpers.mjs';

const UNCONFIGURED_URL = process.env.UNCONFIGURED_URL;
if (!UNCONFIGURED_URL) {
  throw new Error('This test needs UNCONFIGURED_URL, a server started without an organizer password. Run it with: npm run test:e2e');
}
const NOW = at('2026-12-10');

let browser;
before(async () => {
  browser = await launchBrowser();
});
after(() => browser?.close());

test('the API answers 503 admin_not_configured to an organizer sign-in', async () => {
  const response = await fetch(`${UNCONFIGURED_URL}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Test-Now': NOW },
    body: JSON.stringify({ password: 'anything-at-all' }),
  });
  assert.equal(response.status, 503);
  const { ok, error } = await response.json();
  assert.deepEqual([ok, error.code], [false, 'admin_not_configured']);
  assert.match(error.message, /ADMIN_PASSWORD/);
});

test('the gate explains how to set the password up', async () => {
  const panel = await openSite(browser, { now: NOW, viewport: DESKTOP, baseUrl: UNCONFIGURED_URL });
  await panel.goto('/admin/');
  const { page } = panel;
  assert.equal(await page.locator('#gate-setup').isHidden(), true, 'nothing alarming before anyone tries');

  panel.watch.expectFailure({ status: 503, method: 'POST', path: '/api/admin/login' });
  await page.locator('#gate-password').fill('anything-at-all');
  await page.locator('#gate-submit').click();
  const help = page.locator('#gate-setup:not([hidden])');
  await help.waitFor();
  const text = await help.innerText();
  assert.match(text, /The organizer password hasn't been set up yet/i);
  assert.match(text, /ADMIN_PASSWORD/);
  assert.match(text, /wrangler secret put ADMIN_PASSWORD/);
  assert.equal(await page.locator('#app').isHidden(), true);
  panel.watch.assertClean();
  await panel.context.close();
});

test('the public site works all the same', async () => {
  const site = await openSite(browser, { now: NOW, baseUrl: UNCONFIGURED_URL });
  await site.goto('/');
  await site.page.locator('.hero .lockup').waitFor();
  await site.goto('/#rules');
  await site.page.locator('.rules-list').waitFor();
  site.watch.assertClean();
  await site.context.close();
});
