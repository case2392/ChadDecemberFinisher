import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { requestNow } from '../../src/clock.js';
import {
  HttpError, assertTrustedMutation, buildCookie, errorResponse, fileResponse, isMutating, ok, readCookie, readJsonObject,
} from '../../src/http.js';

const URL_TEXT = 'https://finisher.example/api/thing';

function request({ method = 'POST', headers = {}, body } = {}) {
  return new Request(URL_TEXT, { method, headers, body, duplex: body instanceof ReadableStream ? 'half' : undefined });
}

/** A body that arrives in pieces and announces no length. */
function streamOf(...pieces) {
  return new ReadableStream({
    start(controller) {
      for (const piece of pieces) controller.enqueue(piece);
      controller.close();
    },
  });
}

async function rejection(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return assert.fail('expected the call to be refused');
}

describe('responses', () => {
  test('success is { ok: true, ... } and never cached', async () => {
    const response = ok({ value: 1 }, { status: 201, cookies: ['a=1', 'b=2'] });
    assert.equal(response.status, 201);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('Content-Type'), 'application/json; charset=utf-8');
    assert.deepEqual(response.headers.getSetCookie(), ['a=1', 'b=2']);
    assert.deepEqual(await response.json(), { ok: true, value: 1 });
  });

  test('failure is { ok: false, error: { code, message } } with the field when known', async () => {
    const plain = errorResponse(new HttpError(404, 'not_found', 'Nothing here.'));
    assert.equal(plain.status, 404);
    assert.deepEqual(await plain.json(), { ok: false, error: { code: 'not_found', message: 'Nothing here.' } });

    const withField = errorResponse(new HttpError(400, 'bad_request', 'Enter a name.', { field: 'name', headers: { 'Retry-After': '5' } }));
    assert.equal(withField.headers.get('Retry-After'), '5');
    assert.equal(withField.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await withField.json(), { ok: false, error: { code: 'bad_request', message: 'Enter a name.', field: 'name' } });
  });

  test('a file download is an attachment that browsers will not sniff or cache', async () => {
    const response = fileResponse('a,b\r\n', 'text/csv; charset=utf-8', 'export.csv');
    assert.equal(response.headers.get('Content-Disposition'), 'attachment; filename="export.csv"');
    assert.equal(response.headers.get('Content-Type'), 'text/csv; charset=utf-8');
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(await response.text(), 'a,b\r\n');
  });
});

describe('the guard on requests that change something', () => {
  const url = new URL(URL_TEXT);
  const guard = (headers) => () => assertTrustedMutation(request({ headers }), url);

  test('only POST, PUT, PATCH and DELETE change something', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal(isMutating(method), true, method);
    for (const method of ['GET', 'HEAD', 'OPTIONS']) assert.equal(isMutating(method), false, method);
  });

  test('the content type must be JSON', () => {
    guard({ 'Content-Type': 'application/json' })();
    guard({ 'Content-Type': 'Application/JSON; charset=utf-8' })();
    const others = ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/octet-stream'];
    for (const headers of [{}, ...others.map((type) => ({ 'Content-Type': type }))]) {
      assert.throws(guard(headers), { status: 415, code: 'bad_request' }, JSON.stringify(headers));
    }
  });

  test('an Origin header, when present, must be this site', () => {
    const json = { 'Content-Type': 'application/json' };
    guard({ ...json, Origin: 'https://finisher.example' })();
    for (const origin of ['https://evil.example', 'https://finisher.example.evil.example', 'https://finisher.example:8443', 'null', '']) {
      assert.throws(guard({ ...json, Origin: origin }), { status: 403, code: 'forbidden' }, origin);
    }
  });
});

describe('request bodies', () => {
  const encoder = new TextEncoder();
  const json = (body, headers = {}) => readJsonObject(request({ headers: { 'Content-Type': 'application/json', ...headers }, body }));

  test('a JSON object is parsed; an empty body counts as {}', async () => {
    assert.deepEqual(await json('{"name":"Sam","pin":"0421"}'), { name: 'Sam', pin: '0421' });
    assert.deepEqual(await json(''), {});
    assert.deepEqual(await json('  \n'), {});
    assert.deepEqual(await readJsonObject(request({ method: 'DELETE' })), {});
  });

  test('anything that is not a JSON object is a bad request', async () => {
    for (const body of ['{', 'not json', '[1,2]', '"text"', '5', 'null']) {
      const error = await rejection(json(body));
      assert.equal(error.status, 400, body);
      assert.equal(error.code, 'bad_request', body);
    }
  });

  test('JSON over 16 KB is refused as too large, even when no length is announced', async () => {
    const big = JSON.stringify({ text: 'x'.repeat(16 * 1024) });
    const whole = await rejection(json(big));
    assert.deepEqual([whole.status, whole.code, whole.message], [413, 'too_large', 'That request is too large.']);

    const half = new TextEncoder().encode('x'.repeat(10 * 1024));
    const streamed = await rejection(json(streamOf(half, half)));
    assert.deepEqual([streamed.status, streamed.code], [413, 'too_large']);

    const fits = JSON.stringify({ text: 'x'.repeat(15 * 1024) });
    assert.equal((await json(fits)).text.length, 15 * 1024);
  });

  test('a body that announces more than 16 KB is refused before any of it is read', async () => {
    const announced = await rejection(json(streamOf(encoder.encode('{}')), { 'Content-Length': String(16 * 1024 + 1) }));
    assert.deepEqual([announced.status, announced.code], [413, 'too_large']);
  });

  test('exactly 16 KB still fits, one byte more does not', async () => {
    const wrapper = JSON.stringify({ text: '' }).length;
    const exact = JSON.stringify({ text: 'x'.repeat(16 * 1024 - wrapper) });
    assert.equal(encoder.encode(exact).length, 16 * 1024);
    assert.equal((await json(streamOf(encoder.encode(exact)))).text.length, 16 * 1024 - wrapper);
    assert.equal((await rejection(json(streamOf(encoder.encode(`${exact} `))))).code, 'too_large');
  });

  test('a route can allow a larger body, refused the same way above its own limit', async () => {
    const limit = 200 * 1024;
    const large = (options) => (body, headers = {}) =>
      readJsonObject(request({ headers: { 'Content-Type': 'application/json', ...headers }, body }), options);
    const wrapper = JSON.stringify({ image: '' }).length;
    const exact = JSON.stringify({ image: 'A'.repeat(limit - wrapper) });
    assert.equal((await large({ maxBytes: limit })(streamOf(encoder.encode(exact)))).image.length, limit - wrapper);
    assert.equal((await rejection(large({ maxBytes: limit })(streamOf(encoder.encode(`${exact} `))))).code, 'too_large');
    const announced = await rejection(large({ maxBytes: limit })(streamOf(encoder.encode('{}')), { 'Content-Length': String(limit + 1) }));
    assert.deepEqual([announced.status, announced.code], [413, 'too_large']);
    // Without it, the same body is over the ordinary limit.
    assert.equal((await rejection(large()(exact))).code, 'too_large');
  });

  test('a body that arrives in pieces is put together in order', async () => {
    // Cut in the middle of a character that takes two bytes, and with an empty piece in between.
    const bytes = encoder.encode('{"name":"Zo\u00EB","pin":"0421"}');
    const cut = bytes.indexOf(0xC3) + 1;
    const pieces = streamOf(bytes.subarray(0, 3), bytes.subarray(3, cut), new Uint8Array(0), bytes.subarray(cut));
    assert.deepEqual(await json(pieces), { name: 'Zo\u00EB', pin: '0421' });
  });
});

describe('cookies', () => {
  test('a session cookie is HttpOnly, Lax, site-wide, and Secure only over https', () => {
    assert.equal(
      buildCookie('df_session', 'TOKEN', { maxAgeSeconds: 600, secure: true }),
      'df_session=TOKEN; HttpOnly; Path=/; SameSite=Lax; Max-Age=600; Secure',
    );
    assert.equal(
      buildCookie('df_admin', '', { maxAgeSeconds: 0, secure: false }),
      'df_admin=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0',
    );
  });

  test('readCookie finds one cookie among several', () => {
    const withCookies = request({ method: 'GET', headers: { Cookie: 'theme=dark; df_session=abc123; other=x=y' } });
    assert.equal(readCookie(withCookies, 'df_session'), 'abc123');
    assert.equal(readCookie(withCookies, 'other'), 'x=y');
    assert.equal(readCookie(withCookies, 'df_admin'), null);
    assert.equal(readCookie(request({ method: 'GET' }), 'df_session'), null);
  });
});

describe('the test clock', () => {
  const at = (headers, env) => requestNow(request({ method: 'GET', headers }), env);
  const header = { 'X-Test-Now': '2026-12-10T18:00:00Z' };

  test('X-Test-Now sets the time only in test mode', () => {
    assert.equal(at(header, { TEST_MODE: '1' }), Date.parse('2026-12-10T18:00:00Z'));
    for (const env of [{}, { TEST_MODE: '0' }, { TEST_MODE: 'true' }, { TEST_MODE: 1 }]) {
      const now = at(header, env);
      assert.equal(Math.abs(now - Date.now()) < 5000, true, JSON.stringify(env));
    }
  });

  test('without the header test mode uses the real time; a malformed header is a bad request', () => {
    assert.equal(Math.abs(at({}, { TEST_MODE: '1' }) - Date.now()) < 5000, true);
    assert.throws(() => at({ 'X-Test-Now': 'tomorrow' }, { TEST_MODE: '1' }), { status: 400, code: 'bad_request' });
  });
});
