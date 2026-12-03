// Base64url (RFC 4648, section 5): the encoding Web Push uses for keys, salts and
// tokens. Strict on input, because these values come from browsers and secrets, not
// from people: only the URL-safe alphabet, no whitespace, padding allowed but never
// written.

import { decodeBase64, encodeBase64 } from './base64.js';

const BASE64URL = /^[A-Za-z0-9_-]*={0,2}$/;

/** The bytes `text` encodes, or null when it is not base64url. */
export function decodeBase64Url(text) {
  if (typeof text !== 'string' || !BASE64URL.test(text)) return null;
  return decodeBase64(text.replaceAll('-', '+').replaceAll('_', '/'));
}

/** `bytes` as base64url without padding. */
export function encodeBase64Url(bytes) {
  return encodeBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
