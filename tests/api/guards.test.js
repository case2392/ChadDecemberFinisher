// The rules every request has to pass before a route sees it: content type, same-origin,
// body size, known addresses — and the test clock itself.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { BASE_URL, Client, at, expectError, expectOk, joinParticipant, uniquePerson, useTestChallenge } from './helpers.js';

useTestChallenge();

const HOST = new URL(BASE_URL).host;

describe('requests that change something', () => {
  test('must be sent as JSON', async () => {
    const client = new Client();
    const person = JSON.stringify({ ...uniquePerson('Form'), pin: '0421' });
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', null]) {
      const refused = await client.request('POST', '/api/join', { body: person, headers: { 'Content-Type': type } });
      expectError(refused, 415, 'bad_request');
    }
    expectError(await client.request('POST', '/api/logout', { headers: { 'Content-Type': null } }), 415, 'bad_request');
    expectError(await client.request('DELETE', '/api/admin/users/1', { headers: { 'Content-Type': null } }), 415, 'bad_request');
    expectError(await client.request('PATCH', '/api/me', { body: '{}', headers: { 'Content-Type': 'text/plain' } }), 415, 'bad_request');
    // A charset parameter and capitals are fine.
    const accepted = await client.request('POST', '/api/join', { body: person, headers: { 'Content-Type': 'Application/JSON; charset=UTF-8' } });
    expectOk(accepted, 201);
  });

  test('must come from this site when the browser says where they come from', async () => {
    const { client } = await joinParticipant({ label: 'Origin' });
    for (const origin of ['https://evil.example', `http://${HOST}.evil.example`, `http://evil.example:${new URL(BASE_URL).port}`, 'null']) {
      expectError(await client.patch('/api/me', { goal: 'Hijacked' }, { headers: { Origin: origin } }), 403, 'forbidden');
      expectError(await client.post('/api/logout', {}, { headers: { Origin: origin } }), 403, 'forbidden');
    }
    assert.equal(expectOk(await client.get('/api/me')).user.goal, '');
    const sameSite = await client.patch('/api/me', { goal: 'Mine' }, { headers: { Origin: `http://${HOST}` } });
    assert.equal(expectOk(sameSite).user.goal, 'Mine');
    // Reading is not restricted by Origin.
    expectOk(await client.get('/api/state', { headers: { Origin: 'https://evil.example' } }));
  });

  test('never get CORS permission, so other sites cannot call the API from a browser', async () => {
    const client = new Client();
    const preflight = await client.request('OPTIONS', '/api/join', {
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST', 'Content-Type': null },
    });
    assert.equal(preflight.status >= 400, true);
    const responses = [
      preflight,
      await client.get('/api/state', { headers: { Origin: 'https://evil.example' } }),
      await client.post('/api/login', { email: 'a@example.com', pin: '0000' }, { headers: { Origin: 'https://evil.example' } }),
    ];
    for (const response of responses) {
      for (const [name] of response.headers) assert.equal(name.toLowerCase().startsWith('access-control-'), false, name);
    }
  });

  test('may carry at most 16 KB of JSON', async () => {
    const { client } = await joinParticipant({ label: 'Verbose' });
    const tooBig = await client.patch('/api/me', { goal: 'x'.repeat(17 * 1024) });
    expectError(tooBig, 413, 'too_large');
    // Under the limit the request is read and judged on its content.
    const error = expectError(await client.patch('/api/me', { goal: 'x'.repeat(15 * 1024) }), 400, 'bad_request');
    assert.equal(error.field, 'goal');
  });
});

describe('addresses', () => {
  test('an unknown /api address is a JSON 404', async () => {
    const client = new Client();
    for (const path of ['/api', '/api/', '/api/nope', '/api/state/extra', '/api/users', '/api/checkins', '/api/state.json']) {
      expectError(await client.get(path), 404, 'not_found');
    }
    expectError(await client.post('/api/nope'), 404, 'not_found');
  });

  test('the wrong method on a known address says which methods it takes', async () => {
    const client = new Client();
    const refused = await client.post('/api/state');
    expectError(refused, 405, 'bad_request');
    assert.equal(refused.headers.get('Allow'), 'GET');
    const me = await client.request('DELETE', '/api/me');
    expectError(me, 405, 'bad_request');
    assert.equal(me.headers.get('Allow'), 'GET, PATCH');
  });

  test('every JSON answer is uncacheable and typed', async () => {
    const client = new Client();
    for (const response of [await client.get('/api/state'), await client.get('/api/me'), await client.get('/api/nope')]) {
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      assert.equal(response.headers.get('Content-Type'), 'application/json; charset=utf-8');
      assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
    }
  });
});

describe('the test clock', () => {
  test('X-Test-Now sets "now" for one request', async () => {
    const client = new Client();
    for (const instant of [at('2026-11-30'), at('2026-12-16'), at('2027-03-01')]) {
      assert.equal(expectOk(await client.get('/api/state', { now: instant })).server_time, instant);
    }
    assert.equal(expectOk(await client.get('/api/state', { now: '2026-12-16T12:00:00-06:00' })).server_time, at('2026-12-16'));
  });

  test('a value that is not a time is refused instead of being ignored', async () => {
    expectError(await new Client().get('/api/state', { now: 'next tuesday' }), 400, 'bad_request');
  });

  test('without the header the real time is used', async () => {
    const response = await fetch(`${BASE_URL}/api/state`);
    const { server_time: serverTime } = await response.json();
    assert.equal(Math.abs(Date.parse(serverTime) - Date.now()) < 60_000, true);
  });
});
