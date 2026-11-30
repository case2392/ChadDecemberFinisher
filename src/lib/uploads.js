// Rules for uploaded tracker files that need neither the database nor the Worker runtime.

import { ValidationError, normaliseText } from './validate.js';

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_UPLOADS_PER_USER = 5;
export const MAX_TOTAL_UPLOAD_BYTES = 300 * 1024 * 1024;
export const UPLOAD_CHUNK_BYTES = 256 * 1024;
export const ALLOWED_EXTENSIONS = ['pdf', 'xlsx', 'xls', 'csv', 'numbers', 'jpg', 'jpeg', 'png', 'heic', 'webp'];

/** The limits as the API publishes them, so the app can explain a refusal before sending anything. */
export function uploadLimits() {
  return { max_bytes: MAX_UPLOAD_BYTES, max_files: MAX_UPLOADS_PER_USER, extensions: ALLOWED_EXTENSIONS };
}

const MAX_FILE_NAME_LENGTH = 120;
const CONTROL_CHARACTERS = /\p{Cc}/gu;

function allowedTypesSentence() {
  const names = ALLOWED_EXTENSIONS.map((extension) => extension.toUpperCase());
  return `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;
}

/**
 * The name an uploaded file is stored under: the last path segment of what the browser
 * sent, without control or invisible characters, at most 120 characters, and ending in
 * one of the allowed extensions. A long name is shortened rather than refused, keeping
 * its extension.
 */
export function cleanFileName(value, field = 'name') {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError(field, 'The file needs a name. Add it to the address as ?name=your-file.pdf.');
  }
  // Invisible marks go too: a text-direction mark can disguise a file's real extension.
  const name = normaliseText(value)
    .split(/[\\/]/)
    .pop()
    .replace(CONTROL_CHARACTERS, ' ')
    .replace(/\s+/gu, ' ')
    .trim();

  const dot = name.lastIndexOf('.');
  const stem = dot === -1 ? name : name.slice(0, dot).trim();
  const extension = dot === -1 ? '' : name.slice(dot + 1);
  if (!ALLOWED_EXTENSIONS.includes(extension.toLowerCase())) {
    throw new ValidationError(field, `That type of file can't be uploaded. Use a ${allowedTypesSentence()} file.`);
  }
  if (stem === '') {
    throw new ValidationError(field, 'The file needs a name before its extension. Rename it and try again.');
  }
  const room = MAX_FILE_NAME_LENGTH - extension.length - 1;
  return `${[...stem].slice(0, room).join('').trim()}.${extension}`;
}

/** Cuts `bytes` into consecutive views of at most `chunkBytes` each, without copying. */
export function splitIntoChunks(bytes, chunkBytes = UPLOAD_CHUNK_BYTES) {
  const chunks = [];
  for (let offset = 0; offset < bytes.byteLength; offset += chunkBytes) {
    chunks.push(bytes.subarray(offset, offset + chunkBytes));
  }
  return chunks;
}

/** How many chunks a file of `size` bytes is stored in. */
export function chunkCount(size, chunkBytes = UPLOAD_CHUNK_BYTES) {
  return Math.ceil(size / chunkBytes);
}

/**
 * A Content-Disposition header that downloads a file under any Unicode name: a plain
 * ASCII `filename` for old clients plus the RFC 5987 `filename*` that current browsers use.
 */
export function attachmentDisposition(filename) {
  const asciiFallback = filename.replace(/[^\x20-\x7E]|["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}
