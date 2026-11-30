#!/usr/bin/env node
// Runs the API tests against a real, throwaway `wrangler dev`:
// a free port, a brand-new database in a temp directory, the test clock switched on.
// The server and the directory are removed again however the run ends, and the exit
// code is the tests' own.
//
//   node scripts/run-api-tests.mjs [extra `node --test` options]
//   e.g. npm run test:api -- --test-name-pattern="lockout"

import { runWithTeardown, startDevServer, startTestRun } from './lib/dev-server.mjs';

const TEST_GLOB = 'tests/api/**/*.test.js';
const ADMIN_PASSWORD = 'api-tests-organizer-password';

process.exitCode = await runWithTeardown(async (track) => {
  const server = await startDevServer({ adminPassword: ADMIN_PASSWORD, track });
  return () => startTestRun(TEST_GLOB, { BASE_URL: server.baseUrl, ADMIN_PASSWORD }, process.argv.slice(2));
});
