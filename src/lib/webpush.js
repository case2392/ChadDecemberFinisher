// Web Push on WebCrypto alone, without a library: the message encryption of RFC 8291
// (the "aes128gcm" content coding of RFC 8188) and the VAPID authorization of RFC 8292.
// Nothing here sends anything or keeps any state; src/push.js does both.

import { decodeBase64Url, encodeBase64Url } from './base64url.js';

const { subtle } = crypto;
const encoder = new TextEncoder();

const ECDH_P256 = { name: 'ECDH', namedCurve: 'P-256' };
const ECDSA_P256 = { name: 'ECDSA', namedCurve: 'P-256' };
const ES256 = { name: 'ECDSA', hash: 'SHA-256' };

/** An uncompressed P-256 point: 0x04, then 32 bytes of x and 32 of y. */
export const PUBLIC_KEY_BYTES = 65;
export const AUTH_SECRET_BYTES = 16;
const PRIVATE_KEY_BYTES = 32;
const SALT_BYTES = 16;
/**
 * The record size written into the header. A push message is one record, and a push
 * service accepts at most 4096 bytes of body, so that is the limit here too.
 */
const RECORD_SIZE = 4096;
const HEADER_BYTES = SALT_BYTES + 4 + 1 + PUBLIC_KEY_BYTES;
const TAG_BYTES = 16;
/** The delimiter that ends the padding of the last (here: only) record. */
const LAST_RECORD = 0x02;
/** The most plaintext one push message can carry. */
export const MAX_PLAINTEXT_BYTES = RECORD_SIZE - HEADER_BYTES - TAG_BYTES - 1;

/** How long a VAPID token is valid: RFC 8292 allows at most 24 hours. */
export const VAPID_LIFETIME_SECONDS = 12 * 3600;

function concat(...parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

/** ASCII text followed by a zero byte, as the info strings of RFC 8291 are written. */
const zeroTerminated = (text) => concat(encoder.encode(text), [0]);

/** HKDF-SHA-256, extract and expand in one: `length` bytes. */
async function hkdf(salt, ikm, info, length) {
  const key = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** True when `bytes` can be a subscription's public key: 65 bytes, uncompressed, on the curve. */
export async function isUsablePublicKey(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== PUBLIC_KEY_BYTES || bytes[0] !== 0x04) return false;
  try {
    await subtle.importKey('raw', bytes, ECDH_P256, false, []);
    return true;
  } catch {
    return false;
  }
}

/**
 * Encrypts `plaintext` (bytes) for one subscription, whose keys `p256dh` (65 bytes) and
 * `auth` (16 bytes) the browser handed out, and returns the whole request body: the
 * aes128gcm header (salt, record size, the server's public key) and one record.
 *
 * Every message gets a fresh random salt and a fresh ephemeral ECDH key pair. A test
 * passes its own (`salt`, and `serverKeys` as a CryptoKeyPair) to reproduce RFC 8291
 * Appendix A.
 */
export async function encryptPayload(plaintext, { p256dh, auth }, { salt, serverKeys } = {}) {
  if (plaintext.length > MAX_PLAINTEXT_BYTES) throw new RangeError('A push message can carry at most 3993 bytes.');
  const messageSalt = salt ?? crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const keys = serverKeys ?? (await subtle.generateKey(ECDH_P256, false, ['deriveBits']));
  const serverPublic = new Uint8Array(await subtle.exportKey('raw', keys.publicKey));
  const clientPublic = await subtle.importKey('raw', p256dh, ECDH_P256, false, []);
  const sharedSecret = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: clientPublic }, keys.privateKey, 256));

  const keyInfo = concat(zeroTerminated('WebPush: info'), p256dh, serverPublic);
  const ikm = await hkdf(auth, sharedSecret, keyInfo, 32);
  const contentKey = await hkdf(messageSalt, ikm, zeroTerminated('Content-Encoding: aes128gcm'), 16);
  const nonce = await hkdf(messageSalt, ikm, zeroTerminated('Content-Encoding: nonce'), 12);

  const aesKey = await subtle.importKey('raw', contentKey, 'AES-GCM', false, ['encrypt']);
  const record = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, concat(plaintext, [LAST_RECORD])));

  const header = new Uint8Array(HEADER_BYTES);
  header.set(messageSalt, 0);
  new DataView(header.buffer).setUint32(SALT_BYTES, RECORD_SIZE);
  header[SALT_BYTES + 4] = PUBLIC_KEY_BYTES;
  header.set(serverPublic, SALT_BYTES + 5);
  return concat(header, record);
}

function jsonPart(value) {
  return encodeBase64Url(encoder.encode(JSON.stringify(value)));
}

/**
 * The VAPID key pair of the server, from the two secrets as base64url: the public key
 * as a 65-byte uncompressed point, the private key as the 32-byte scalar. Resolves to
 * `{ publicKey, signingKey }` (the public key as text, for the Authorization header and
 * the browser; the private key as a CryptoKey that can only sign), or null when either
 * is malformed or the two do not belong together: a token signed with a key that does
 * not match the public one would be refused by every push service.
 */
export async function importVapidKeys(publicKeyText, privateKeyText) {
  const publicBytes = decodeBase64Url(publicKeyText);
  const privateBytes = decodeBase64Url(privateKeyText);
  if (publicBytes?.length !== PUBLIC_KEY_BYTES || publicBytes[0] !== 0x04) return null;
  if (privateBytes?.length !== PRIVATE_KEY_BYTES) return null;
  const point = {
    kty: 'EC',
    crv: 'P-256',
    x: encodeBase64Url(publicBytes.subarray(1, 33)),
    y: encodeBase64Url(publicBytes.subarray(33)),
  };
  try {
    const signingKey = await subtle.importKey('jwk', { ...point, d: encodeBase64Url(privateBytes) }, ECDSA_P256, false, ['sign']);
    const verifyingKey = await subtle.importKey('raw', publicBytes, ECDSA_P256, false, ['verify']);
    const probe = encoder.encode('vapid key pair check');
    const signature = await subtle.sign(ES256, signingKey, probe);
    if (!(await subtle.verify(ES256, verifyingKey, signature, probe))) return null;
    return { publicKey: encodeBase64Url(publicBytes), signingKey };
  } catch {
    return null;
  }
}

/**
 * A VAPID token (an ES256 JWT) for one push service: `audience` is the origin of the
 * endpoint, `subject` how the push service can reach the sender (an https: URL here).
 * It expires VAPID_LIFETIME_SECONDS after `nowMs`.
 */
export async function vapidToken({ audience, subject, signingKey, nowMs }) {
  const unsigned = `${jsonPart({ typ: 'JWT', alg: 'ES256' })}.${jsonPart({
    aud: audience,
    exp: Math.floor(nowMs / 1000) + VAPID_LIFETIME_SECONDS,
    sub: subject,
  })}`;
  // WebCrypto's ECDSA signature is already r and s side by side, the form JWS uses.
  const signature = new Uint8Array(await subtle.sign(ES256, signingKey, encoder.encode(unsigned)));
  return `${unsigned}.${encodeBase64Url(signature)}`;
}

/** The Authorization header of a push request (RFC 8292, section 3). */
export function vapidAuthorization(token, publicKey) {
  return `vapid t=${token}, k=${publicKey}`;
}
