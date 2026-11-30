// Storing uploaded tracker files in D1 (R2 is not enabled on the account) and reading
// them back.
//
// A file is cut into 256 KB chunks. D1 passes a bound BLOB as a JSON array with one
// number per byte and hands BLOBs back the same way, which costs roughly 100 ms of CPU
// per megabyte — far beyond the Workers Free budget. So the bytes cross the binding as
// hex text instead, converted by the runtime's native Uint8Array hex methods on this
// side and by SQLite's unhex()/hex() on the other. The column still holds a real BLOB.

import { BINARY_TYPE, conflict, downloadHeaders, readBody } from './http.js';
import {
  MAX_TOTAL_UPLOAD_BYTES, MAX_UPLOAD_BYTES, MAX_UPLOADS_PER_USER, attachmentDisposition, chunkCount, splitIntoChunks,
} from './lib/uploads.js';
import { ValidationError } from './lib/validate.js';

const CHUNKS_PER_BATCH = 4;
// A row whose chunks never all arrived (the request died half-way) is cleared out
// once it is this old.
const ABANDONED_AFTER_MS = 10 * 60_000;
const MEGABYTE = 1024 * 1024;

const TOO_LARGE_MESSAGE = `That file is too big. The limit is ${MAX_UPLOAD_BYTES / MEGABYTE} MB.`;

/** Reads the uploaded file from the request body: 1 byte to 5 MB. */
export async function readUploadedFile(request) {
  const bytes = await readBody(request, MAX_UPLOAD_BYTES, TOO_LARGE_MESSAGE);
  if (bytes.byteLength === 0) throw new ValidationError('file', 'That file is empty. Choose a file with something in it.');
  return bytes;
}

function deleteAbandonedStatements(ctx) {
  const cutoff = new Date(ctx.now - ABANDONED_AFTER_MS).toISOString();
  return [
    ctx.db
      .prepare('DELETE FROM upload_chunks WHERE upload_id IN (SELECT id FROM uploads WHERE size = 0 AND created_at < ?)')
      .bind(cutoff),
    ctx.db.prepare('DELETE FROM uploads WHERE size = 0 AND created_at < ?').bind(cutoff),
  ];
}

// Both caps look at finished files only, so a row abandoned half-way never counts against anyone.
const FILES_OF_USER = '(SELECT COUNT(*) FROM uploads WHERE user_id = ?1 AND size > 0)';
const BYTES_STORED = '(SELECT COALESCE(SUM(size), 0) FROM uploads)';

/**
 * Reserves the upload's row and returns its id. The row starts with size 0, which marks
 * it as unfinished: unfinished rows are never listed, counted or downloadable. Throws
 * 409 when the participant already has five files or the shared storage is full.
 */
async function reserveUpload(ctx, userId, filename, size) {
  const results = await ctx.db.batch([
    ...deleteAbandonedStatements(ctx),
    ctx.db
      .prepare(
        `INSERT INTO uploads (user_id, filename, size, created_at)
         SELECT ?1, ?2, 0, ?3
         WHERE ${FILES_OF_USER} < ?4 AND ${BYTES_STORED} + ?5 <= ?6
         RETURNING id`,
      )
      .bind(userId, filename, ctx.nowIso, MAX_UPLOADS_PER_USER, size, MAX_TOTAL_UPLOAD_BYTES),
    ctx.db.prepare(`SELECT ${FILES_OF_USER} AS count`).bind(userId),
  ]);
  const reserved = results.at(-2).results[0];
  if (reserved) return reserved.id;
  if (results.at(-1).results[0].count >= MAX_UPLOADS_PER_USER) {
    throw conflict(`You can keep up to ${MAX_UPLOADS_PER_USER} files here. Delete one first, then upload again.`);
  }
  throw conflict('The space for uploaded files is full. Please ask the organizer to make room.');
}

/** Statements that remove one upload and its chunks, whatever state it is in. */
export function deleteUploadStatements(db, uploadId) {
  return [
    db.prepare('DELETE FROM upload_chunks WHERE upload_id = ?').bind(uploadId),
    db.prepare('DELETE FROM uploads WHERE id = ?').bind(uploadId),
  ];
}

/** Like deleteUploadStatements, but only for a finished upload that belongs to `userId`. */
export function deleteOwnUploadStatements(db, uploadId, userId) {
  return [
    db
      .prepare('DELETE FROM upload_chunks WHERE upload_id IN (SELECT id FROM uploads WHERE id = ? AND user_id = ? AND size > 0)')
      .bind(uploadId, userId),
    db.prepare('DELETE FROM uploads WHERE id = ? AND user_id = ? AND size > 0').bind(uploadId, userId),
  ];
}

/** Statements that remove everything a participant uploaded. */
export function deleteUserUploadsStatements(db, userId) {
  return [
    db.prepare('DELETE FROM upload_chunks WHERE upload_id IN (SELECT id FROM uploads WHERE user_id = ?)').bind(userId),
    db.prepare('DELETE FROM uploads WHERE user_id = ?').bind(userId),
  ];
}

export function deleteAllUploadsStatements(db) {
  return [db.prepare('DELETE FROM upload_chunks'), db.prepare('DELETE FROM uploads')];
}

/**
 * Statement that marks the upload finished by giving it its real size — only when
 * every chunk is in place and both caps still hold. The caps are checked again here,
 * in the same transaction as the last chunks, so that uploads running side by side
 * cannot slip past them together.
 */
function finishStatement(db, { uploadId, userId, size }) {
  return db
    .prepare(
      `UPDATE uploads SET size = ?3
       WHERE id = ?2
         AND (SELECT COUNT(*) FROM upload_chunks WHERE upload_id = ?2) = ?4
         AND ${FILES_OF_USER} < ?5 AND ${BYTES_STORED} + ?3 <= ?6`,
    )
    .bind(userId, uploadId, size, chunkCount(size), MAX_UPLOADS_PER_USER, MAX_TOTAL_UPLOAD_BYTES);
}

/**
 * Writes the chunks a few per transaction; the last transaction also finishes the
 * upload. Returns whether it was finished.
 */
async function writeChunks(db, uploadId, userId, bytes) {
  const chunks = splitIntoChunks(bytes);
  let results = [];
  for (let first = 0; first < chunks.length; first += CHUNKS_PER_BATCH) {
    const statements = chunks.slice(first, first + CHUNKS_PER_BATCH).map((chunk, index) =>
      db
        .prepare('INSERT INTO upload_chunks (upload_id, seq, data) VALUES (?, ?, unhex(?))')
        .bind(uploadId, first + index, chunk.toHex()));
    if (first + CHUNKS_PER_BATCH >= chunks.length) {
      statements.push(finishStatement(db, { uploadId, userId, size: bytes.byteLength }));
    }
    results = await db.batch(statements);
  }
  return results.at(-1).meta.changes === 1;
}

/**
 * Stores `bytes` as a new upload of `userId`. Throws 409 when the participant already
 * has five files, the shared storage is full, or a parallel upload took the last
 * place while this one was being written. Nothing is left behind on failure.
 */
export async function storeUpload(ctx, userId, filename, bytes) {
  const uploadId = await reserveUpload(ctx, userId, filename, bytes.byteLength);
  let finished = false;
  try {
    finished = await writeChunks(ctx.db, uploadId, userId, bytes);
  } finally {
    if (!finished) await ctx.db.batch(deleteUploadStatements(ctx.db, uploadId));
  }
  if (!finished) throw conflict("That upload couldn't be finished. Please try again.");
}

/** Feeds the file's chunks into `writable` a few at a time, so only about 1 MB is in memory at once. */
async function streamChunks(db, upload, writable) {
  const writer = writable.getWriter();
  try {
    const total = chunkCount(upload.size);
    for (let first = 0; first < total; first += CHUNKS_PER_BATCH) {
      const { results } = await db
        .prepare('SELECT hex(data) AS hex FROM upload_chunks WHERE upload_id = ? AND seq >= ? AND seq < ? ORDER BY seq')
        .bind(upload.id, first, first + CHUNKS_PER_BATCH)
        .all();
      for (const row of results) await writer.write(Uint8Array.fromHex(row.hex));
    }
    await writer.close();
  } catch (error) {
    console.error('Upload download failed', error?.stack ?? error);
    await writer.abort(error).catch(() => {});
  }
}

/** The download response for a finished upload row (`{ id, filename, size }`): the stored bytes, exactly. */
export function downloadResponse(db, upload) {
  // A fixed-length stream is what lets the response carry a Content-Length while streaming.
  const { readable, writable } = new FixedLengthStream(upload.size);
  streamChunks(db, upload, writable);
  return new Response(readable, { headers: downloadHeaders(BINARY_TYPE, attachmentDisposition(upload.filename)) });
}
