#!/usr/bin/env node
// Runs the end-to-end browser tests against real, throwaway `wrangler dev` servers:
// free ports, brand-new databases in temp directories, the test clock switched on.
// Two servers are started: the site with an organizer password and the test VAPID keys
// (push notifications on; scripts/lib/test-vapid.mjs), and a second one with neither,
// for the "organizer password not set up" screen and a site without notifications.
// Both are removed again however the run ends, and the exit code is the tests' own.
// The site also runs the Worker's cron handler on GET /__scheduled, and the test-only
// POST /api/test/tick does the same at the test clock's time; tests/support/
// push-service.mjs is a stand-in push service the tests can subscribe a browser to.
//
//   node scripts/run-e2e.mjs [extra `node --test` options]
//   e.g. npm run test:e2e -- --test-name-pattern="leaderboard"
//
// The tests drive Chromium through the Playwright library, which is deliberately not a
// dependency of this project (it is large, and only these tests need it). It has to be
// installed globally on the machine that runs them:
//
//   npm install -g playwright && npx playwright install chromium

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

import { runWithTeardown, startDevServer, startTestRun } from './lib/dev-server.mjs';
import { TEST_VAPID_VARS } from './lib/test-vapid.mjs';

const TEST_GLOB = 'tests/e2e/**/*.test.mjs';
const ADMIN_PASSWORD = 'e2e-tests-organizer-password';

const MISSING_PLAYWRIGHT = `The end-to-end tests need the Playwright library, installed globally:

  npm install -g playwright && npx playwright install chromium

It is not listed in package.json on purpose; see the top of scripts/run-e2e.mjs.`;

function globalModulesDirectory() {
  try {
    return execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

/**
 * The NODE_PATH with which `require('playwright')` works in the test files, or null when
 * Playwright cannot be found. A global install is only visible to Node through
 * NODE_PATH, so npm's global directory is added to whatever is already set.
 */
function nodePathWithPlaywright() {
  const directories = [...(process.env.NODE_PATH ?? '').split(path.delimiter), globalModulesDirectory()].filter(Boolean);
  const require = createRequire(import.meta.url);
  try {
    require.resolve('playwright', { paths: [process.cwd(), ...directories] });
  } catch {
    return null;
  }
  return directories.join(path.delimiter);
}

const nodePath = nodePathWithPlaywright();
if (nodePath === null) {
  console.error(MISSING_PLAYWRIGHT);
  process.exit(1);
}

process.exitCode = await runWithTeardown(async (track) => {
  const [site, unconfigured] = await Promise.all([
    startDevServer({ adminPassword: ADMIN_PASSWORD, vars: TEST_VAPID_VARS, testScheduled: true, track }),
    startDevServer({ adminPassword: '', track }),
  ]);
  const env = { BASE_URL: site.baseUrl, UNCONFIGURED_URL: unconfigured.baseUrl, ADMIN_PASSWORD, NODE_PATH: nodePath };
  // --test-force-exit: when a name pattern leaves a file without any test to run, Node
  // runs that file's `after` hook without waiting for its `before` hook, so the browser
  // the hook is still launching is never closed and the file would never end.
  return () => startTestRun(TEST_GLOB, env, ['--test-force-exit', ...process.argv.slice(2)]);
});
