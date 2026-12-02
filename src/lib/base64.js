// Base64 to bytes and back, with the runtime's own native conversions.
//
// workerd has Uint8Array.fromBase64 and Uint8Array.prototype.toBase64, which turn a
// 100 KB photo around without a line of JavaScript per byte. Node 22, which runs the
// unit tests, has neither, so there the conversions fall back to atob and btoa. Both
// paths accept and refuse the same text: the standard alphabet only (no "-" or "_"),
// ASCII whitespace ignored, padding optional.

/** The bytes `text` encodes, or null when it is not valid base64. */
export function decodeBase64(text) {
  if (typeof text !== 'string') return null;
  try {
    if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(text);
    const binary = atob(text);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

const CHUNK = 0x8000;

/** `bytes` as standard base64 with padding. */
export function encodeBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let binary = '';
  for (let start = 0; start < bytes.length; start += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(start, start + CHUNK));
  }
  return btoa(binary);
}
