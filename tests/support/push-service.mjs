// A stand-in push service for the tests, shared by the API tests and the browser tests.
// The real ones (Google's, Mozilla's, Apple's, Microsoft's) cannot be reached from here,
// and a test has to see what a member's phone would see, so this one:
//
// - hands out devices: `newDevice()` makes a key pair and an auth secret the way a
//   browser does and returns the subscription to give the server
//   (`{ endpoint, keys: { p256dh, auth } }`), with the endpoint on this service;
// - checks every push the way a push service does: the VAPID token (an ES256 JWT,
//   signed with the server's key, for this service's origin, not expired and not
//   valid for more than 24 hours, with the expected subject) and the headers;
// - decrypts the message with the device's private key and reads the notification
//   (RFC 8291, implemented here on node:crypto, independently of the Worker's code);
// - answers 201, or whatever a test asks for (404, 410, 429, 500), for every device
//   or for one.
//
// It listens on 127.0.0.1, which the server accepts as an endpoint in test mode only.
//
//   const push = await MockPushService.start();
//   const device = push.newDevice();
//   await member.client.put('/api/me/push', device.subscription);
//   ... await push.waitFor(1);
//   push.notifications(device)  // → [{ title, body, url, tag }]
//   await push.stop();

import {
  createECDH, createHmac, createDecipheriv, createPublicKey, randomBytes, randomUUID, verify,
} from 'node:crypto';
import http from 'node:http';

import { TEST_VAPID_PUBLIC_KEY } from '../../scripts/lib/test-vapid.mjs';

/** What the server sends as the VAPID subject unless VAPID_SUBJECT says otherwise. */
export const DEFAULT_VAPID_SUBJECT = 'https://decemberfinisher.com';
const DAY_SECONDS = 86_400;
const base64url = (bytes) => Buffer.from(bytes).toString('base64url');
const fromBase64url = (text) => Buffer.from(text, 'base64url');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

/**
 * Decrypts a Web Push message body (RFC 8291 with the aes128gcm content coding of
 * RFC 8188, one record) for the device whose keys are `privateKey` (32 bytes),
 * `publicKey` (65 bytes) and `auth` (16 bytes). Returns the plaintext as a Buffer;
 * throws when the message is malformed or does not decrypt.
 */
export function decryptPushMessage(body, { privateKey, publicKey, auth }) {
  const message = Buffer.from(body);
  if (message.length < 21) throw new Error('The message is shorter than its header.');
  const salt = message.subarray(0, 16);
  const recordSize = message.readUInt32BE(16);
  const keyIdLength = message[20];
  if (keyIdLength !== 65) throw new Error(`The key id is ${keyIdLength} bytes, not a 65-byte public key.`);
  const serverPublic = message.subarray(21, 21 + keyIdLength);
  const record = message.subarray(21 + keyIdLength);
  if (record.length > recordSize) throw new Error('The record is longer than the record size: there is more than one.');

  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(privateKey));
  const sharedSecret = ecdh.computeSecret(serverPublic);
  // HKDF written out (RFC 5869): extract with the salt, expand one block with counter 1.
  const hkdf = (hkdfSalt, ikm, info, length) =>
    hmac(hmac(hkdfSalt, ikm), Buffer.concat([info, Buffer.from([1])])).subarray(0, length);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info'), Buffer.from([0]), Buffer.from(publicKey), serverPublic]);
  const ikm = hkdf(Buffer.from(auth), sharedSecret, keyInfo, 32);
  const contentKey = hkdf(salt, ikm, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm'), Buffer.from([0])]), 16);
  const nonce = hkdf(salt, ikm, Buffer.concat([Buffer.from('Content-Encoding: nonce'), Buffer.from([0])]), 12);

  const decipher = createDecipheriv('aes-128-gcm', contentKey, nonce);
  decipher.setAuthTag(record.subarray(record.length - 16));
  const padded = Buffer.concat([decipher.update(record.subarray(0, record.length - 16)), decipher.final()]);
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end -= 1;
  if (padded[end] !== 0x02) throw new Error('The record does not end with the delimiter of a last record (0x02).');
  return padded.subarray(0, end);
}

/**
 * Checks a VAPID Authorization header (RFC 8292). Returns `{ claims, problems }`: the
 * token's claims, and a list of everything wrong with it (empty when it is valid).
 */
export function checkVapid(header, { audience, publicKey = TEST_VAPID_PUBLIC_KEY, subject = DEFAULT_VAPID_SUBJECT, nowMs = Date.now() }) {
  const problems = [];
  const match = /^vapid t=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+), k=([A-Za-z0-9_-]+)$/.exec(header ?? '');
  if (!match) return { claims: null, problems: [`The Authorization header is not "vapid t=…, k=…": ${header}`] };
  const [, token, key] = match;
  if (key !== publicKey) problems.push('k is not the server\'s public key.');

  const [headerPart, claimsPart, signaturePart] = token.split('.');
  const parse = (part) => {
    try {
      return JSON.parse(fromBase64url(part).toString('utf8'));
    } catch {
      return null;
    }
  };
  const jwtHeader = parse(headerPart);
  const claims = parse(claimsPart);
  if (jwtHeader?.alg !== 'ES256' || jwtHeader?.typ !== 'JWT') problems.push(`The JWT header is ${JSON.stringify(jwtHeader)}.`);
  if (claims === null) return { claims, problems: [...problems, 'The claims are not JSON.'] };

  const point = fromBase64url(key);
  const verifier = createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: base64url(point.subarray(1, 33)), y: base64url(point.subarray(33)) },
    format: 'jwk',
  });
  const signature = fromBase64url(signaturePart);
  const signed = Buffer.from(`${headerPart}.${claimsPart}`);
  if (signature.length !== 64 || !verify('sha256', signed, { key: verifier, dsaEncoding: 'ieee-p1363' }, signature)) {
    problems.push('The signature does not verify with the public key.');
  }
  if (claims.aud !== audience) problems.push(`aud is ${claims.aud}, not ${audience}.`);
  const nowSeconds = Math.floor(nowMs / 1000);
  if (!Number.isInteger(claims.exp) || claims.exp <= nowSeconds) problems.push(`exp ${claims.exp} is not in the future.`);
  else if (claims.exp > nowSeconds + DAY_SECONDS) problems.push(`exp ${claims.exp} is more than 24 hours away.`);
  if (claims.sub !== subject) problems.push(`sub is ${claims.sub}, not ${subject}.`);
  return { claims, problems };
}

/** A browser's side of a subscription: a P-256 key pair and an auth secret. */
function browserKeys() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { privateKey: ecdh.getPrivateKey(), publicKey: ecdh.getPublicKey(), auth: randomBytes(16) };
}

export class MockPushService {
  #server;
  #devices = new Map();
  #received = [];
  #defaultStatus = 201;
  #waiters = new Set();
  #options;

  constructor(server, options) {
    this.#server = server;
    this.#options = options;
  }

  /**
   * Starts the service on a free port of 127.0.0.1. `publicKey` and `subject` are what
   * the VAPID token must carry: by default the test key pair's and the server's default.
   */
  static async start({ publicKey = TEST_VAPID_PUBLIC_KEY, subject = DEFAULT_VAPID_SUBJECT } = {}) {
    let service;
    const server = http.createServer((request, response) => service.#handle(request, response));
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    service = new MockPushService(server, { publicKey, subject });
    return service;
  }

  get origin() {
    return `http://127.0.0.1:${this.#server.address().port}`;
  }

  /**
   * A new device, as a browser would subscribe it: `{ id, endpoint, subscription }`,
   * where `subscription` is the body for PUT /api/me/push (and what the browser's
   * PushSubscription.toJSON() would give). `status` makes this device's pushes answer
   * with that status from the start.
   */
  newDevice({ status = null } = {}) {
    const id = randomUUID();
    const keys = browserKeys();
    const endpoint = `${this.origin}/push/${id}`;
    const device = {
      id,
      endpoint,
      subscription: { endpoint, expirationTime: null, keys: { p256dh: base64url(keys.publicKey), auth: base64url(keys.auth) } },
    };
    this.#devices.set(id, { ...device, keys, status });
    return device;
  }

  /** Answers every push with `status` from now on, or only those for `device` when given. */
  respondWith(status, device = null) {
    if (device) this.#devices.get(device.id).status = status;
    else this.#defaultStatus = status;
  }

  /**
   * Every push received, oldest first: `{ device, status, ttl, urgency, topic,
   * contentEncoding, contentType, claims, problems, notification }`. `device` is the id
   * of the device (null for an endpoint this service never handed out), `status` what
   * was answered, `notification` the decrypted JSON, `problems` everything a real push
   * service would have objected to (empty for a good push).
   */
  received({ device = null } = {}) {
    return this.#received.filter((push) => device === null || push.device === device.id);
  }

  /** The notifications that reached `device` (answered with a 2xx), oldest first. */
  notifications(device) {
    return this.received({ device }).filter((push) => push.status < 300).map((push) => push.notification);
  }

  /** Every problem with any push received so far, as text; empty when all were good. */
  problems() {
    return this.#received.flatMap((push) => push.problems.map((problem) => `${push.device}: ${problem}`));
  }

  /** Forgets what was received and answers 201 again for every device. */
  reset() {
    this.#received = [];
    this.#defaultStatus = 201;
    for (const device of this.#devices.values()) device.status = null;
  }

  /** Resolves once `count` pushes have been received in all (rejects after `timeoutMs`). */
  waitFor(count, timeoutMs = 10_000) {
    if (this.#received.length >= count) return Promise.resolve(this.received());
    return new Promise((resolve, reject) => {
      const waiter = { count, resolve };
      const timer = setTimeout(() => {
        this.#waiters.delete(waiter);
        reject(new Error(`Expected ${count} pushes within ${timeoutMs} ms, received ${this.#received.length}.`));
      }, timeoutMs);
      waiter.resolve = (value) => {
        clearTimeout(timer);
        resolve(value);
      };
      this.#waiters.add(waiter);
    });
  }

  stop() {
    return new Promise((resolve) => this.#server.close(() => resolve()));
  }

  async #handle(request, response) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const id = /^\/push\/([0-9a-f-]+)$/.exec(request.url)?.[1];
    const device = id ? this.#devices.get(id) : undefined;
    const push = {
      device: device?.id ?? null,
      method: request.method,
      ttl: request.headers.ttl === undefined ? null : Number(request.headers.ttl),
      urgency: request.headers.urgency ?? null,
      topic: request.headers.topic ?? null,
      contentEncoding: request.headers['content-encoding'] ?? null,
      contentType: request.headers['content-type'] ?? null,
      claims: null,
      problems: [],
      notification: null,
      status: 404,
    };
    if (device) {
      this.#inspect(request, body, device, push);
      push.status = push.problems.length > 0 ? 400 : (device.status ?? this.#defaultStatus);
    } else {
      push.problems.push(`A push to an endpoint this service never handed out: ${request.url}`);
    }
    this.#received.push(push);
    response.writeHead(push.status, { 'Content-Type': 'text/plain' }).end();
    for (const waiter of this.#waiters) {
      if (this.#received.length >= waiter.count) {
        this.#waiters.delete(waiter);
        waiter.resolve(this.received());
      }
    }
  }

  #inspect(request, body, device, push) {
    if (request.method !== 'POST') push.problems.push(`The method is ${request.method}, not POST.`);
    if (push.contentEncoding !== 'aes128gcm') push.problems.push(`Content-Encoding is ${push.contentEncoding}.`);
    if (push.contentType !== 'application/octet-stream') push.problems.push(`Content-Type is ${push.contentType}.`);
    if (!Number.isInteger(push.ttl) || push.ttl < 0) push.problems.push(`TTL is ${request.headers.ttl}.`);
    if (push.topic !== null && !/^[A-Za-z0-9_-]{1,32}$/.test(push.topic)) push.problems.push(`Topic ${push.topic} is not allowed.`);
    const vapid = checkVapid(request.headers.authorization, { audience: this.origin, ...this.#options });
    push.claims = vapid.claims;
    push.problems.push(...vapid.problems);
    try {
      push.notification = JSON.parse(decryptPushMessage(body, device.keys).toString('utf8'));
    } catch (error) {
      push.problems.push(`The message could not be read: ${error.message}`);
    }
  }
}
