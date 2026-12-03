// What a push subscription has to be. Its endpoint is an address the Worker will fetch,
// so the allowlist is tested as the server-side request forgery guard it is.

import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { describe, test } from 'node:test';

import { PUSH_SERVICE_HOSTS, allowedEndpoint, cleanSubscription, endpointKey } from '../../src/lib/push-subscription.js';
import { ValidationError } from '../../src/lib/validate.js';

const ACCEPTED = [
  'https://fcm.googleapis.com/fcm/send/dGVzdA:APA91bH-token_value',
  'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABk',
  'https://web.push.apple.com/QGuN3nSuHGVSgPmFyd2aOS0WAG6s',
  'https://wns2-by3p.notify.windows.com/w/?token=BQYAAAB%2bZ%2fQ',
  'https://FCM.GoogleAPIs.com/fcm/send/x',
  'https://fcm.googleapis.com:443/fcm/send/x',
];

const REFUSED = {
  'plain http': 'http://fcm.googleapis.com/fcm/send/x',
  'another host': 'https://evil.example/push',
  'a look-alike ending in an allowed host': 'https://fcm.googleapis.com.evil.example/x',
  'a look-alike sharing a suffix': 'https://evilfcm.googleapis.com.example/x',
  'a host that merely ends with the same letters': 'https://notfcm.googleapis.com.evil/x',
  'an allowed name as a prefix': 'https://push.apple.com-evil.example/x',
  'an allowed name glued to another': 'https://xpush.apple.com/x',
  'credentials before the host': 'https://fcm.googleapis.com@evil.example/x',
  'credentials naming nobody': 'https://user:pass@fcm.googleapis.com/x',
  'a backslash trick': 'https:\\\\evil.example\\fcm.googleapis.com',
  'a fragment hiding the host': 'https://evil.example#@fcm.googleapis.com/x',
  'a query hiding the host': 'https://evil.example/?fcm.googleapis.com',
  'another port': 'https://fcm.googleapis.com:8443/x',
  'port 80 over https': 'https://fcm.googleapis.com:80/x',
  'an IPv4 literal': 'https://142.250.190.74/fcm/send/x',
  'a decimal IPv4 literal': 'https://2130706433/x',
  'an IPv6 literal': 'https://[::1]/x',
  'the loopback name': 'https://localhost/x',
  'a trailing dot': 'https://fcm.googleapis.com./x',
  'another scheme': 'ftp://fcm.googleapis.com/x',
  'a data URL': 'data:text/plain,fcm.googleapis.com',
  'a relative address': '/fcm/send/x',
  'not an address': 'fcm.googleapis.com',
  'empty': '',
  'too long': `https://fcm.googleapis.com/${'x'.repeat(2048)}`,
  'a test address outside test mode': 'http://127.0.0.1:9000/push/1',
  'an allowed host with a look-alike letter (a Greek omicron)': `https://fcm.googleapis.c${String.fromCodePoint(0x3bf)}m/x`,
};

describe('the push service allowlist', () => {
  test('lets through the push services of the browsers people use, over https on the default port', () => {
    assert.deepEqual(PUSH_SERVICE_HOSTS, ['fcm.googleapis.com', 'push.services.mozilla.com', 'push.apple.com', 'notify.windows.com']);
    for (const endpoint of ACCEPTED) assert.equal(typeof allowedEndpoint(endpoint), 'string', endpoint);
  });

  test('stores the address written out the standard way', () => {
    assert.equal(allowedEndpoint('https://FCM.GoogleAPIs.com:443/fcm/send/x'), 'https://fcm.googleapis.com/fcm/send/x');
    assert.equal(allowedEndpoint(ACCEPTED[3]), ACCEPTED[3], 'percent-escapes stay as they are');
    // An empty user is no user: the parsed address has no credentials and is stored without the "@".
    assert.equal(allowedEndpoint('https://@fcm.googleapis.com/x'), 'https://fcm.googleapis.com/x');
    assert.equal(endpointKey('https://FCM.googleapis.com/fcm/send/x'), 'https://fcm.googleapis.com/fcm/send/x');
    assert.equal(endpointKey('not a url'), 'not a url');
  });

  test('refuses everything else', () => {
    for (const [what, endpoint] of Object.entries(REFUSED)) assert.equal(allowedEndpoint(endpoint), null, what);
    for (const value of [null, undefined, 42, ['https://fcm.googleapis.com/x'], { href: 'https://fcm.googleapis.com/x' }]) {
      assert.equal(allowedEndpoint(value), null, String(value));
    }
  });

  test('in test mode, and only then, also lets through http://127.0.0.1 on an explicit port', () => {
    const testMode = { testMode: true };
    assert.equal(allowedEndpoint('http://127.0.0.1:9000/push/1', testMode), 'http://127.0.0.1:9000/push/1');
    for (const endpoint of ['http://127.0.0.1/push/1', 'http://localhost:9000/push/1', 'http://127.0.0.2:9000/x', 'http://10.0.0.1:9000/x', 'http://evil.example:9000/x']) {
      assert.equal(allowedEndpoint(endpoint, testMode), null, endpoint);
    }
    assert.equal(allowedEndpoint('https://fcm.googleapis.com/x', testMode), 'https://fcm.googleapis.com/x');
    assert.equal(allowedEndpoint('http://127.0.0.1:9000/push/1', { testMode: false }), null);
  });
});

function browserKeys() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') };
}

/**
 * A browser key written in standard base64 with a "+" or "/" in it, which base64url never
 * has. (About one random key in fifteen has neither; its standard base64 then differs only
 * by "=" padding, which is allowed, so such a key would not test the alphabet.)
 */
function standardBase64Key() {
  for (;;) {
    const standard = Buffer.from(browserKeys().p256dh, 'base64url').toString('base64');
    if (/[+/]/.test(standard)) return standard;
  }
}

function refusal(body, options) {
  try {
    cleanSubscription(body, options);
  } catch (error) {
    assert.equal(error instanceof ValidationError, true);
    assert.match(error.message, /^[A-Z"].*[.!?]$/s);
    return error.field;
  }
  return assert.fail(`accepted ${JSON.stringify(body)}`);
}

describe('a subscription', () => {
  const keys = browserKeys();
  const endpoint = 'https://fcm.googleapis.com/fcm/send/abc';

  test("is the browser's own JSON: the endpoint and both keys, tidied", () => {
    const clean = cleanSubscription({ endpoint, keys });
    assert.deepEqual({ ...clean, p256dhBytes: clean.p256dhBytes.length }, { endpoint, p256dh: keys.p256dh, auth: keys.auth, p256dhBytes: 65 });
    const padded = cleanSubscription({ endpoint, keys: { p256dh: `${keys.p256dh}=`, auth: `${keys.auth}==` } });
    assert.deepEqual([padded.p256dh, padded.auth], [keys.p256dh, keys.auth], 'stored without padding');
  });

  test('is refused, naming the field, when anything is missing or wrong', () => {
    const wrongKey = Buffer.from(keys.p256dh, 'base64url');
    wrongKey[0] = 0x02;
    const cases = [
      [{ keys }, 'endpoint'],
      [{ endpoint: 42, keys }, 'endpoint'],
      [{ endpoint: 'https://evil.example/x', keys }, 'endpoint'],
      [{ endpoint }, 'keys'],
      [{ endpoint, keys: 'x' }, 'keys'],
      [{ endpoint, keys: [keys.p256dh, keys.auth] }, 'keys'],
      [{ endpoint, keys: { auth: keys.auth } }, 'keys.p256dh'],
      [{ endpoint, keys: { p256dh: keys.p256dh } }, 'keys.auth'],
      [{ endpoint, keys: { ...keys, extra: 'x' } }, 'keys.extra'],
      [{ endpoint, keys: { ...keys, p256dh: keys.p256dh.slice(0, -4) } }, 'keys.p256dh'],
      [{ endpoint, keys: { ...keys, p256dh: wrongKey.toString('base64url') } }, 'keys.p256dh'],
      [{ endpoint, keys: { ...keys, p256dh: standardBase64Key() } }, 'keys.p256dh'],
      [{ endpoint, keys: { ...keys, auth: `${keys.auth}AAAA` } }, 'keys.auth'],
      [{ endpoint, keys: { ...keys, auth: 12 } }, 'keys.auth'],
    ];
    for (const [body, field] of cases) assert.equal(refusal(body), field, JSON.stringify(body));
  });
});
