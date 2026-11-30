import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  ALLOWED_EXTENSIONS, MAX_UPLOAD_BYTES, MAX_UPLOADS_PER_USER, UPLOAD_CHUNK_BYTES, attachmentDisposition, chunkCount,
  cleanFileName, splitIntoChunks, uploadLimits,
} from '../../src/lib/uploads.js';
import { ValidationError } from '../../src/lib/validate.js';

function assertRefused(value) {
  assert.throws(() => cleanFileName(value), (error) => {
    assert.ok(error instanceof ValidationError, `expected a ValidationError, got ${error}`);
    assert.equal(error.field, 'name');
    assert.match(error.message, /^[A-Z].*\.$/s);
    return true;
  }, JSON.stringify(value));
}

describe('file names', () => {
  test('an ordinary name is kept as it is', () => {
    assert.equal(cleanFileName('Sam Lee - December Finisher 2026.pdf'), 'Sam Lee - December Finisher 2026.pdf');
    assert.equal(cleanFileName('Zoë – tracker (final).xlsx'), 'Zoë – tracker (final).xlsx');
  });

  test('every allowed extension is accepted in any letter case', () => {
    for (const extension of ALLOWED_EXTENSIONS) {
      assert.equal(cleanFileName(`tracker.${extension}`), `tracker.${extension}`);
      assert.equal(cleanFileName(`tracker.${extension.toUpperCase()}`), `tracker.${extension.toUpperCase()}`);
    }
  });

  test('other types, and names without an extension, are refused', () => {
    for (const name of ['virus.exe', 'page.html', 'script.js', 'archive.zip', 'tracker.pdf.exe', 'tracker', 'tracker.']) {
      assertRefused(name);
    }
  });

  test('a missing or blank name is refused', () => {
    for (const name of [undefined, null, '', '   ', 42]) assertRefused(name);
    assertRefused('.pdf');
    assertRefused('  .pdf');
  });

  test('only the last path segment is kept', () => {
    assert.equal(cleanFileName('C:\\Users\\sam\\Desktop\\tracker.pdf'), 'tracker.pdf');
    assert.equal(cleanFileName('/home/sam/tracker.pdf'), 'tracker.pdf');
    assert.equal(cleanFileName('../../etc/tracker.csv'), 'tracker.csv');
  });

  test('control and invisible characters are removed and spacing is tidied', () => {
    assert.equal(cleanFileName('my\u0000 tracker\r\n.pdf'), 'my tracker.pdf');
    assert.equal(cleanFileName('  my \t  tracker.png '), 'my tracker.png');
    // A right-to-left override could make "…fdp.exe" read as "…exe.pdf".
    assertRefused('tracker\u202Efdp.exe');
    assert.equal(cleanFileName('tracker\u202E.pdf'), 'tracker.pdf');
  });

  test('a long name is shortened to 120 characters and keeps its extension', () => {
    const cleaned = cleanFileName(`${'n'.repeat(300)}.numbers`);
    assert.equal([...cleaned].length, 120);
    assert.equal(cleaned.endsWith('.numbers'), true);
    const emoji = cleanFileName(`${'🔥'.repeat(200)}.jpg`);
    assert.equal([...emoji].length, 120);
    assert.equal(emoji.endsWith('.jpg'), true);
    assert.equal(cleanFileName(`${'n'.repeat(116)}.pdf`), `${'n'.repeat(116)}.pdf`);
  });
});

describe('chunks', () => {
  test('a file is cut into consecutive pieces that share its memory', () => {
    const bytes = Uint8Array.from({ length: 10 }, (_, index) => index);
    const chunks = splitIntoChunks(bytes, 4);
    assert.deepEqual(chunks.map((chunk) => [...chunk]), [[0, 1, 2, 3], [4, 5, 6, 7], [8, 9]]);
    assert.equal(chunks.every((chunk) => chunk.buffer === bytes.buffer), true);
  });

  test('exact multiples have no short last piece; an empty file has no pieces', () => {
    assert.deepEqual(splitIntoChunks(new Uint8Array(8), 4).map((chunk) => chunk.length), [4, 4]);
    assert.deepEqual(splitIntoChunks(new Uint8Array(3), 4).map((chunk) => chunk.length), [3]);
    assert.deepEqual(splitIntoChunks(new Uint8Array(0), 4), []);
  });

  test('chunkCount agrees with splitIntoChunks, at the default size too', () => {
    for (const size of [1, 3, 4, 5, 8, 9]) {
      assert.equal(chunkCount(size, 4), splitIntoChunks(new Uint8Array(size), 4).length, `size ${size}`);
    }
    assert.equal(chunkCount(UPLOAD_CHUNK_BYTES), 1);
    assert.equal(chunkCount(UPLOAD_CHUNK_BYTES + 1), 2);
    assert.equal(splitIntoChunks(new Uint8Array(UPLOAD_CHUNK_BYTES + 1)).length, 2);
  });
});

describe('download header', () => {
  test('a plain name appears in both forms', () => {
    assert.equal(
      attachmentDisposition('Sam - December Finisher 2026.pdf'),
      'attachment; filename="Sam - December Finisher 2026.pdf"; filename*=UTF-8\'\'Sam%20-%20December%20Finisher%202026.pdf',
    );
  });

  test('accents, quotes and backslashes cannot break out of the header', () => {
    const header = attachmentDisposition('Zoë "the\\best" (1)\'*.pdf');
    assert.equal(
      header,
      'attachment; filename="Zo_ _the_best_ (1)\'*.pdf"; filename*=UTF-8\'\'Zo%C3%AB%20%22the%5Cbest%22%20%281%29%27%2A.pdf',
    );
    assert.equal(/[^\x20-\x7E]/.test(header), false);
  });

  test('the encoded form decodes back to the exact name', () => {
    const name = '李雷 – tracker 100%.xlsx';
    const encoded = attachmentDisposition(name).split("filename*=UTF-8''")[1];
    assert.equal(decodeURIComponent(encoded), name);
  });
});

test('the published limits are the ones the server enforces', () => {
  assert.deepEqual(uploadLimits(), {
    max_bytes: MAX_UPLOAD_BYTES, max_files: MAX_UPLOADS_PER_USER, extensions: ALLOWED_EXTENSIONS,
  });
});
