// Tokens, hashes and constant-time comparison, all through WebCrypto.

const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const HASH_BITS = 256;
const encoder = new TextEncoder();

function toBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function fromBase64Url(text) {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function equalInConstantTime(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a[index] ^ b[index];
  return difference === 0;
}

async function sha256Bytes(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

async function pbkdf2(secret, salt) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS },
    key,
    HASH_BITS,
  );
  return new Uint8Array(bits);
}

/** An opaque, unguessable token for a session cookie. */
export function randomToken() {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/** SHA-256 of a session token: the only form in which sessions are stored. */
export async function hashToken(token) {
  return toBase64Url(await sha256Bytes(token));
}

/** Hashes a PIN or password for storage. Returns `{ salt, hash }`, both base64url. */
export async function hashSecret(secret) {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  return { salt: toBase64Url(salt), hash: toBase64Url(await pbkdf2(secret, salt)) };
}

export async function verifySecret(secret, salt, hash) {
  const derived = await pbkdf2(secret, fromBase64Url(salt));
  return equalInConstantTime(derived, fromBase64Url(hash));
}

/**
 * Compares two plain strings without leaking where they differ or how long they are:
 * both are digested first, so the comparison always covers 32 bytes.
 */
export async function stringsMatch(a, b) {
  const [digestA, digestB] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
  return equalInConstantTime(digestA, digestB);
}
