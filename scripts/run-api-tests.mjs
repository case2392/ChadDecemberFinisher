#!/usr/bin/env node
// Runs the API tests against a real, throwaway `wrangler dev`:
// a free port, a brand-new database in a temp directory, the test clock switched on.
// The server and the directory are removed again however the run ends, and the exit
// code is the tests' own.
//
//   node scripts/run-api-tests.mjs [extra `node --test` options]
//   e.g. npm run test:api -- --test-name-pattern="lockout"

import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WRANGLER = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const TEST_GLOB = 'tests/api/**/*.test.js';
const ADMIN_PASSWORD = 'api-tests-organizer-password';
const READY_TIMEOUT_MS = 120_000;

/** Finds `count` different free ports by holding them all open at once before letting go. */
async function freePorts(count) {
  const probes = await Promise.all(Array.from({ length: count }, () => new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => resolve(probe));
  })));
  const ports = probes.map((probe) => probe.address().port);
  await Promise.all(probes.map((probe) => new Promise((resolve) => probe.close(resolve))));
  return ports;
}

function startServer(port, inspectorPort, stateDirectory) {
  const server = spawn(
    process.execPath,
    [
      WRANGLER, 'dev',
      '--ip', '127.0.0.1',
      '--port', String(port),
      '--inspector-port', String(inspectorPort),
      '--persist-to', stateDirectory,
      '--var', 'TEST_MODE:1',
      '--var', `ADMIN_PASSWORD:${ADMIN_PASSWORD}`,
    ],
    {
      cwd: ROOT,
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
      stdio: ['ignore', 'pipe', 'pipe'],
      // Its own process group, so the workerd child it starts can be stopped with it.
      detached: true,
    },
  );
  server.log = '';
  const capture = (chunk) => { server.log += chunk; };
  server.stdout.setEncoding('utf8').on('data', capture);
  server.stderr.setEncoding('utf8').on('data', capture);
  return server;
}

function stopServer(server) {
  if (server.exitCode !== null || server.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const forceKill = setTimeout(() => signalGroup(server, 'SIGKILL'), 5000);
    server.once('exit', () => {
      clearTimeout(forceKill);
      resolve();
    });
    signalGroup(server, 'SIGTERM');
  });
}

function signalGroup(server, signal) {
  try {
    process.kill(-server.pid, signal);
  } catch {
    // Already gone.
  }
}

/**
 * Resolves once the server answers; rejects if wrangler exits or takes too long.
 * It asks for a static path on purpose: the API, and with it the database, stays
 * untouched so the tests can make the very first request themselves.
 */
async function waitUntilReady(server, baseUrl) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`wrangler dev exited with code ${server.exitCode}.`);
    if (server.log.includes('Ready on')) {
      try {
        await fetch(`${baseUrl}/ready-check`);
        return;
      } catch {
        // Not accepting connections yet.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`wrangler dev was not ready after ${READY_TIMEOUT_MS / 1000} seconds.`);
}

/** Starts the test run. Returns the child process and a promise for its exit code. */
function startTests(baseUrl, extraArguments) {
  // One file at a time: the files share one database and each resets it for itself.
  const child = spawn(process.execPath, ['--test', '--test-concurrency=1', ...extraArguments, TEST_GLOB], {
    cwd: ROOT,
    env: { ...process.env, BASE_URL: baseUrl, ADMIN_PASSWORD },
    stdio: 'inherit',
  });
  const exitCode = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
  return { child, exitCode };
}

async function main() {
  const stateDirectory = await mkdtemp(path.join(os.tmpdir(), 'december-finisher-api-tests-'));
  const [port, inspectorPort] = await freePorts(2);
  const baseUrl = `http://127.0.0.1:${port}`;
  const server = startServer(port, inspectorPort, stateDirectory);
  let tests = null;

  let cleanedUp = false;
  const cleanUp = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    tests?.child.kill();
    await stopServer(server);
    await rm(stateDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(signal, async () => {
      await cleanUp();
      process.exit(130);
    });
  }

  try {
    await waitUntilReady(server, baseUrl);
    tests = startTests(baseUrl, process.argv.slice(2));
    return await tests.exitCode;
  } catch (error) {
    console.error(`${error.message}\n--- wrangler dev output ---\n${server.log}`);
    return 1;
  } finally {
    await cleanUp();
  }
}

process.exitCode = await main();
