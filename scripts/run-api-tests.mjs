#!/usr/bin/env node
// Runs the API tests against real, throwaway `wrangler dev` servers: free ports,
// brand-new databases in temp directories, the test clock switched on. Six servers are
// started: one whose database the Worker creates itself, with push notifications on (the
// test VAPID keys of scripts/lib/test-vapid.mjs, and GET /__scheduled running the cron
// handler); a second whose database already has the shape of the live one, which an
// earlier version of the schema created (tests/api/legacy-database.js); a third whose
// database was seeded before the newest settings existed
// (tests/api/seeded-earlier-database.js); a fourth whose database is the live one as it
// stands when the schema goes from version 1 to 2, members, check-ins and the
// organizer's changes included (tests/api/version-one-database.js); a fifth whose
// database is the live one when it goes from version 2 to 3, with push on
// (tests/api/version-two-database.js); and a sixth with a new database and no VAPID
// keys, where push stays off. All are removed again however the run ends, and the exit
// code is the tests' own.
//
//   node scripts/run-api-tests.mjs [extra `node --test` options]
//   e.g. npm run test:api -- --test-name-pattern="lockout"

import { LEGACY_DATABASE_SQL } from '../tests/api/legacy-database.js';
import { SEEDED_EARLIER_SQL } from '../tests/api/seeded-earlier-database.js';
import { VERSION_ONE_DATABASE_SQL } from '../tests/api/version-one-database.js';
import { VERSION_TWO_DATABASE_SQL } from '../tests/api/version-two-database.js';
import { runWithTeardown, startDevServer, startTestRun } from './lib/dev-server.mjs';
import { TEST_VAPID_VARS } from './lib/test-vapid.mjs';

const TEST_GLOB = 'tests/api/**/*.test.js';
const ADMIN_PASSWORD = 'api-tests-organizer-password';

process.exitCode = await runWithTeardown(async (track) => {
  const [server, legacy, seededEarlier, versionOne, versionTwo, pushOff] = await Promise.all([
    startDevServer({ adminPassword: ADMIN_PASSWORD, vars: TEST_VAPID_VARS, testScheduled: true, track }),
    startDevServer({ adminPassword: ADMIN_PASSWORD, databaseSql: LEGACY_DATABASE_SQL, track }),
    startDevServer({ adminPassword: ADMIN_PASSWORD, databaseSql: SEEDED_EARLIER_SQL, track }),
    startDevServer({ adminPassword: ADMIN_PASSWORD, databaseSql: VERSION_ONE_DATABASE_SQL, track }),
    startDevServer({ adminPassword: ADMIN_PASSWORD, databaseSql: VERSION_TWO_DATABASE_SQL, vars: TEST_VAPID_VARS, track }),
    startDevServer({ adminPassword: ADMIN_PASSWORD, track }),
  ]);
  const env = {
    BASE_URL: server.baseUrl,
    LEGACY_URL: legacy.baseUrl,
    SEEDED_EARLIER_URL: seededEarlier.baseUrl,
    VERSION_ONE_URL: versionOne.baseUrl,
    VERSION_TWO_URL: versionTwo.baseUrl,
    PUSH_OFF_URL: pushOff.baseUrl,
    ADMIN_PASSWORD,
  };
  return () => startTestRun(TEST_GLOB, env, process.argv.slice(2));
});
