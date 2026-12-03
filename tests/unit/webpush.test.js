// Web Push without a library: the message encryption of RFC 8291 and the VAPID token of
// RFC 8292, both on WebCrypto. The encryption is checked against the RFC's own worked
// example byte for byte, and every message is read back by the independent decryptor of
// the tests' stand-in push service (node:crypto, not WebCrypto).

import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { describe, test } from 'node:test';

import { decodeBase64Url, encodeBase64Url } from '../../src/lib/base64url.js';
import {
  MAX_PLAINTEXT_BYTES, VAPID_LIFETIME_SECONDS, encryptPayload, importVapidKeys, isUsablePublicKey, vapidAuthorization,
  vapidToken,
} from '../../src/lib/webpush.js';
import { TEST_VAPID_PRIVATE_KEY, TEST_VAPID_PUBLIC_KEY } from '../../scripts/lib/test-vapid.mjs';
import { checkVapid, decryptPushMessage } from '../support/push-service.mjs';

const bytes = (text) => decodeBase64Url(text);
const ECDH_P256 = { name: 'ECDH', namedCurve: 'P-256' };

/** RFC 8291, Appendix A: every input of the example, and the message it produces. */
const APPENDIX_A = {
  plaintext: 'When I grow up, I want to be a watermelon',
  serverPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  serverPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  clientPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  clientPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  message: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

async function appendixServerKeys() {
  const point = bytes(APPENDIX_A.serverPublic);
  const jwk = { kty: 'EC', crv: 'P-256', x: encodeBase64Url(point.subarray(1, 33)), y: encodeBase64Url(point.subarray(33)), d: APPENDIX_A.serverPrivate };
  return {
    privateKey: await crypto.subtle.importKey('jwk', jwk, ECDH_P256, false, ['deriveBits']),
    publicKey: await crypto.subtle.importKey('raw', point, ECDH_P256, true, []),
  };
}

/** A subscription as a browser makes one: its keys, and the private half a test reads with. */
function browserDevice() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = new Uint8Array(randomBytes(16));
  return {
    keys: { p256dh: new Uint8Array(ecdh.getPublicKey()), auth },
    decryptWith: { privateKey: ecdh.getPrivateKey(), publicKey: ecdh.getPublicKey(), auth },
  };
}

const text = (value) => new TextEncoder().encode(value);

describe('the message encryption (RFC 8291)', () => {
  test('reproduces the example of RFC 8291, Appendix A, byte for byte', async () => {
    const body = await encryptPayload(
      text(APPENDIX_A.plaintext),
      { p256dh: bytes(APPENDIX_A.clientPublic), auth: bytes(APPENDIX_A.auth) },
      { salt: bytes(APPENDIX_A.salt), serverKeys: await appendixServerKeys() },
    );
    assert.equal(encodeBase64Url(body), APPENDIX_A.message);
  });

  test("the example reads back with the client's private key", () => {
    const plaintext = decryptPushMessage(bytes(APPENDIX_A.message), {
      privateKey: bytes(APPENDIX_A.clientPrivate), publicKey: bytes(APPENDIX_A.clientPublic), auth: bytes(APPENDIX_A.auth),
    });
    assert.equal(plaintext.toString('utf8'), APPENDIX_A.plaintext);
  });

  test('every message has its own salt and server key, one record, and reads back on the device', async () => {
    const device = browserDevice();
    const notification = JSON.stringify({ title: 'December Finisher', body: 'Sam, you haven\'t checked in today.', url: '/#today', tag: 'auto-1' });
    const [first, second] = await Promise.all([encryptPayload(text(notification), device.keys), encryptPayload(text(notification), device.keys)]);
    for (const body of [first, second]) {
      const view = new DataView(body.buffer, body.byteOffset);
      assert.equal(view.getUint32(16), 4096, 'record size');
      assert.equal(body[20], 65, 'the key id is the 65-byte server public key');
      assert.equal(body[21], 0x04, 'an uncompressed point');
      assert.equal(body.length, 16 + 4 + 1 + 65 + text(notification).length + 1 + 16, 'one record: the text, the delimiter, the tag');
      assert.equal(decryptPushMessage(body, device.decryptWith).toString('utf8'), notification);
    }
    assert.notDeepEqual(first.subarray(0, 16), second.subarray(0, 16), 'a fresh salt');
    assert.notDeepEqual(first.subarray(21, 86), second.subarray(21, 86), 'a fresh server key');
  });

  test('text in any script survives the round trip', async () => {
    const device = browserDevice();
    const notification = JSON.stringify({ body: 'Zoë, 李雷 and José: 🔥 keep going' });
    assert.equal(decryptPushMessage(await encryptPayload(text(notification), device.keys), device.decryptWith).toString('utf8'), notification);
  });

  test('a message larger than one push can carry is refused before anything is encrypted', async () => {
    const device = browserDevice();
    const atLimit = await encryptPayload(new Uint8Array(MAX_PLAINTEXT_BYTES), device.keys);
    assert.equal(atLimit.length, 4096, 'the largest message fills a whole push');
    await assert.rejects(encryptPayload(new Uint8Array(MAX_PLAINTEXT_BYTES + 1), device.keys), RangeError);
  });

  test("a subscription's public key has to be an uncompressed point on the curve", async () => {
    const device = browserDevice();
    assert.equal(await isUsablePublicKey(device.keys.p256dh), true);
    const offCurve = Uint8Array.from(device.keys.p256dh);
    offCurve[64] ^= 1;
    const compressed = Uint8Array.from(device.keys.p256dh);
    compressed[0] = 0x02;
    for (const key of [offCurve, compressed, device.keys.p256dh.subarray(0, 64), new Uint8Array(65), 'BCVx']) {
      assert.equal(await isUsablePublicKey(key), false);
    }
  });
});

describe('the VAPID keys and token (RFC 8292)', () => {
  test('the test key pair is accepted: the public key as text and a key that can only sign', async () => {
    const keys = await importVapidKeys(TEST_VAPID_PUBLIC_KEY, TEST_VAPID_PRIVATE_KEY);
    assert.equal(keys.publicKey, TEST_VAPID_PUBLIC_KEY);
    assert.deepEqual([keys.signingKey.type, keys.signingKey.extractable, keys.signingKey.usages], ['private', false, ['sign']]);
  });

  test('a missing, malformed or mismatched key leaves push off', async () => {
    const other = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
    const otherPrivate = (await crypto.subtle.exportKey('jwk', other.privateKey)).d;
    const otherPublic = encodeBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', other.publicKey)));
    const refused = [
      [undefined, TEST_VAPID_PRIVATE_KEY], [TEST_VAPID_PUBLIC_KEY, undefined], ['', ''],
      [TEST_VAPID_PUBLIC_KEY.slice(0, -2), TEST_VAPID_PRIVATE_KEY],
      [`${TEST_VAPID_PUBLIC_KEY}AA`, TEST_VAPID_PRIVATE_KEY],
      [TEST_VAPID_PUBLIC_KEY, TEST_VAPID_PRIVATE_KEY.slice(0, -2)],
      [TEST_VAPID_PUBLIC_KEY.replace(/^B/, 'A'), TEST_VAPID_PRIVATE_KEY],
      [TEST_VAPID_PUBLIC_KEY.replaceAll('_', '/').replaceAll('-', '+'), TEST_VAPID_PRIVATE_KEY],
      [` ${TEST_VAPID_PUBLIC_KEY}`, TEST_VAPID_PRIVATE_KEY],
      [TEST_VAPID_PUBLIC_KEY, otherPrivate],
      [otherPublic, TEST_VAPID_PRIVATE_KEY],
    ];
    for (const [publicKey, privateKey] of refused) {
      assert.equal(await importVapidKeys(publicKey, privateKey), null, JSON.stringify([publicKey, privateKey]));
    }
    assert.notEqual(await importVapidKeys(otherPublic, otherPrivate), null, 'a pair of its own is fine');
  });

  test('the token is an ES256 JWT for the endpoint origin, valid for 12 hours, naming the subject', async () => {
    const { publicKey, signingKey } = await importVapidKeys(TEST_VAPID_PUBLIC_KEY, TEST_VAPID_PRIVATE_KEY);
    const nowMs = Date.parse('2026-12-10T18:00:30.500Z');
    const token = await vapidToken({ audience: 'https://fcm.googleapis.com', subject: 'https://decemberfinisher.com', signingKey, nowMs });
    const [header, claims, signature] = token.split('.').map((part) => decodeBase64Url(part));
    assert.deepEqual(JSON.parse(new TextDecoder().decode(header)), { typ: 'JWT', alg: 'ES256' });
    assert.deepEqual(JSON.parse(new TextDecoder().decode(claims)), {
      aud: 'https://fcm.googleapis.com', exp: Math.floor(nowMs / 1000) + 12 * 3600, sub: 'https://decemberfinisher.com',
    });
    assert.equal(VAPID_LIFETIME_SECONDS, 12 * 3600);
    assert.equal(signature.length, 64, 'r and s, 32 bytes each');

    const verifier = await crypto.subtle.importKey('raw', decodeBase64Url(publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const signed = text(token.split('.').slice(0, 2).join('.'));
    assert.equal(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifier, signature, signed), true);
    const tampered = text(`${token.split('.')[0]}.${encodeBase64Url(text(JSON.stringify({ aud: 'https://evil.example', exp: 1, sub: 'x' })))}`);
    assert.equal(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifier, signature, tampered), false);

    // The stand-in push service's own check (node:crypto) agrees.
    const authorization = vapidAuthorization(token, publicKey);
    assert.equal(authorization, `vapid t=${token}, k=${TEST_VAPID_PUBLIC_KEY}`);
    assert.deepEqual(checkVapid(authorization, { audience: 'https://fcm.googleapis.com', nowMs }).problems, []);
    assert.equal(checkVapid(authorization, { audience: 'https://web.push.apple.com', nowMs }).problems.length, 1);
    assert.equal(checkVapid(authorization, { audience: 'https://fcm.googleapis.com', nowMs: nowMs + 12 * 3600_000 }).problems.length, 1);
  });
});
