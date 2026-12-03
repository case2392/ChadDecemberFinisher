// What the test runners share: starting a throwaway `wrangler dev` on a free port with a
// brand-new database and the test clock switched on, waiting until it answers, and
// stopping it again together with everything it started.

import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WRANGLER = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const WRANGLER_ENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
// The D1 binding in wrangler.jsonc.
const DATABASE = 'DB';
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

function signalGroup(process_, signal) {
  try {
    process.kill(-process_.pid, signal);
  } catch {
    // Already gone.
  }
}

function stopProcess(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const forceKill = setTimeout(() => signalGroup(child, 'SIGKILL'), 5000);
    child.once('exit', () => {
      clearTimeout(forceKill);
      resolve();
    });
    signalGroup(child, 'SIGTERM');
  });
}

/**
 * Resolves once the server answers; rejects if wrangler exits or takes too long.
 * It asks for a static path on purpose: the API, and with it the database, stays
 * untouched so the tests can make the very first request themselves.
 */
async function waitUntilReady(child, baseUrl, output) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`wrangler dev exited with code ${child.exitCode}.`);
    if (output().includes('Ready on')) {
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

/** Runs `sql` against the local database kept under `stateDirectory`, which no server is using yet. */
async function runSql(stateDirectory, sql) {
  const command = [WRANGLER, 'd1', 'execute', DATABASE, '--local', '--persist-to', stateDirectory, '--command', sql];
  try {
    await promisify(execFile)(process.execPath, command, { cwd: ROOT, env: WRANGLER_ENV });
  } catch (error) {
    throw new Error(`Could not prepare the test database.\n--- wrangler d1 execute output ---\n${error.stdout}${error.stderr}`);
  }
}

/**
 * Starts `wrangler dev` with TEST_MODE on, the given organizer password (an empty one
 * leaves organizer sign-in unconfigured) and its own empty database in a temp directory.
 * Resolves to `{ baseUrl, stop() }` once the server answers. `stop()` ends the server
 * and removes the directory, and may be called more than once.
 *
 * `databaseSql`, when given, is run against the database before the server starts, so
 * the Worker's first request meets a database it did not create itself.
 *
 * `vars` are more variables for the Worker, such as the test VAPID keys
 * (scripts/lib/test-vapid.mjs) that switch push notifications on. Without them the VAPID
 * variables are passed empty, because wrangler dev also reads a developer's .dev.vars,
 * which may hold keys (.dev.vars.example does): a server meant to have push off keeps
 * it off, as the empty organizer password keeps sign-in unconfigured. `testScheduled`
 * makes the server run the Worker's cron handler on GET /__scheduled, as the cron
 * trigger does in production (wrangler dev never runs it on its own).
 *
 * `track` is handed that same object the moment the process exists, before it is ready,
 * so that whoever tears things down can stop a server that is still starting.
 */
const NO_PUSH_VARS = { VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', VAPID_SUBJECT: '' };

export async function startDevServer({ adminPassword, databaseSql = null, vars = {}, testScheduled = false, track = () => {} }) {
  const stateDirectory = await mkdtemp(path.join(os.tmpdir(), 'december-finisher-tests-'));
  if (databaseSql !== null) {
    await runSql(stateDirectory, databaseSql).catch(async (error) => {
      await rm(stateDirectory, { recursive: true, force: true });
      throw error;
    });
  }
  const [port, inspectorPort] = await freePorts(2);
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(
    process.execPath,
    [
      WRANGLER, 'dev',
      '--ip', '127.0.0.1',
      '--port', String(port),
      '--inspector-port', String(inspectorPort),
      '--persist-to', stateDirectory,
      '--var', 'TEST_MODE:1',
      '--var', `ADMIN_PASSWORD:${adminPassword}`,
      ...Object.entries({ ...NO_PUSH_VARS, ...vars }).flatMap(([name, value]) => ['--var', `${name}:${value}`]),
      ...(testScheduled ? ['--test-scheduled'] : []),
    ],
    {
      cwd: ROOT,
      env: WRANGLER_ENV,
      stdio: ['ignore', 'pipe', 'pipe'],
      // Its own process group, so the workerd child it starts can be stopped with it.
      detached: true,
    },
  );
  let log = '';
  const capture = (chunk) => { log += chunk; };
  child.stdout.setEncoding('utf8').on('data', capture);
  child.stderr.setEncoding('utf8').on('data', capture);

  let stopped = null;
  const server = {
    baseUrl,
    stop() {
      stopped ??= stopProcess(child)
        .then(() => rm(stateDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
      return stopped;
    },
  };
  track(server);

  try {
    await waitUntilReady(child, baseUrl, () => log);
  } catch (error) {
    throw new Error(`${error.message}\n--- wrangler dev output ---\n${log}`);
  }
  return server;
}

/**
 * Runs `node --test` over `testGlob`, one file at a time (the files share one database
 * and each resets it for itself), with `env` added to the environment. Returns the
 * child process and a promise for its exit code.
 */
export function startTestRun(testGlob, env, extraArguments = []) {
  const child = spawn(process.execPath, ['--test', '--test-concurrency=1', ...extraArguments, testGlob], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: 'inherit',
  });
  const exitCode = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
  return { child, exitCode };
}

/**
 * The frame both runners share. `prepare(track)` brings up what the tests need, handing
 * every server to `track` (see startDevServer), and returns the function that starts the
 * tests (see startTestRun). Everything is torn down however the run ends: normally, on a
 * failure to start, or on Ctrl-C. Resolves to the exit code to finish with.
 */
export async function runWithTeardown(prepare) {
  const servers = [];
  let tests = null;
  let cleanedUp = false;
  const cleanUp = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    tests?.child.kill();
    await Promise.all(servers.map((server) => server.stop()));
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(signal, async () => {
      await cleanUp();
      process.exit(130);
    });
  }

  try {
    const startTests = await prepare((server) => servers.push(server));
    tests = startTests();
    return await tests.exitCode;
  } catch (error) {
    console.error(error.message);
    return 1;
  } finally {
    await cleanUp();
  }
}
