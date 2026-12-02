import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import {
  AVATAR_FIELD, AVATAR_MAX_BYTES, AVATAR_MAX_SIDE, AVATAR_MIN_SIDE, AVATAR_REQUEST_BYTES, cleanAvatarImage,
} from '../../src/lib/avatar.js';
import { ValidationError } from '../../src/lib/validate.js';

const fixture = (name) => new Uint8Array(readFileSync(new URL(`../fixtures/avatars/${name}`, import.meta.url)));
const base64 = (bytes) => Buffer.from(bytes).toString('base64');
const encoder = new TextEncoder();

/** The message of the refusal, after checking that it is one for the "image" field written as a sentence. */
function refusal(value) {
  try {
    cleanAvatarImage(value);
  } catch (error) {
    assert.equal(error instanceof ValidationError, true, String(error));
    assert.equal(error.field, 'image');
    assert.match(error.message, /^[A-Z].*[.!?]$/s);
    return error.message;
  }
  return assert.fail('expected the photo to be refused');
}

/** A real photo padded out to exactly `size` bytes with comment segments right after its start. */
function paddedTo(size) {
  const photo = fixture('clean-256.jpg');
  const padded = new Uint8Array(size);
  padded.set(photo.subarray(0, 2));
  let offset = 2;
  let missing = size - photo.length;
  while (missing > 0) {
    // A segment takes from 4 to 65,537 bytes; never leave fewer than 4 for the next one.
    let length = Math.min(missing, 0x10001);
    if (missing - length > 0 && missing - length < 4) length -= 4;
    padded.set([0xff, 0xfe, (length - 2) >> 8, (length - 2) & 0xff], offset);
    offset += length;
    missing -= length;
  }
  padded.set(photo.subarray(2), offset);
  return padded;
}

describe('a profile photo', () => {
  test('the limits', () => {
    assert.deepEqual(
      [AVATAR_FIELD, AVATAR_MAX_BYTES, AVATAR_MIN_SIDE, AVATAR_MAX_SIDE, AVATAR_REQUEST_BYTES],
      ['image', 100 * 1024, 64, 512, 200 * 1024],
    );
    // A photo of the largest size still fits the request limit as base64 inside JSON.
    assert.equal(JSON.stringify({ image: `data:image/jpeg;base64,${'A'.repeat(Math.ceil(AVATAR_MAX_BYTES / 3) * 4)}` }).length < AVATAR_REQUEST_BYTES, true);
  });

  test('as the crop screen makes it is accepted, and stored as plain base64 of the same bytes', () => {
    const photo = fixture('clean-256.jpg');
    const accepted = cleanAvatarImage(base64(photo));
    assert.deepEqual(accepted.bytes, photo);
    assert.equal(accepted.base64, base64(photo));
  });

  test('behind a data: URL prefix, or with line breaks, is accepted the same', () => {
    const photo = fixture('clean-256.jpg');
    for (const prefix of ['data:image/jpeg;base64,', 'DATA:image/jpeg;BASE64,', 'data:;base64,']) {
      assert.equal(cleanAvatarImage(`${prefix}${base64(photo)}`).base64, base64(photo), prefix);
    }
    const wrapped = base64(photo).replace(/.{76}/g, '$&\r\n');
    assert.equal(cleanAvatarImage(wrapped).base64, base64(photo));
  });

  test('a progressive JPEG is accepted', () => {
    assert.deepEqual(cleanAvatarImage(base64(fixture('progressive-256.jpg'))).bytes, fixture('progressive-256.jpg'));
  });

  test('may be exactly 100 KB, not a byte more', () => {
    assert.equal(cleanAvatarImage(base64(paddedTo(AVATAR_MAX_BYTES))).bytes.length, AVATAR_MAX_BYTES);
    assert.match(refusal(base64(paddedTo(AVATAR_MAX_BYTES + 1))), /too large/);
  });

  test('with an Exif or XMP segment, or IPTC data, is refused and the person is sent to the crop screen', () => {
    assert.match(refusal(base64(fixture('exif-256.jpg'))), /where it was taken.*crop screen/);
    const photo = fixture('clean-256.jpg');
    for (const marker of [0xe1, 0xed]) {
      const segment = [0xff, marker, 0, 8, ...encoder.encode('XMP\0\0\0')];
      const withSegment = new Uint8Array([...photo.subarray(0, 2), ...segment, ...photo.subarray(2)]);
      assert.match(refusal(base64(withSegment)), /crop screen/, marker.toString(16));
    }
  });

  test('that is not square, too small or too large is refused', () => {
    assert.match(refusal(base64(fixture('wide-320x256.jpg'))), /square/);
    assert.match(refusal(base64(fixture('tiny-32.jpg'))), /too small/);
    assert.match(refusal(base64(fixture('large-600.jpg'))), /at most 512 pixels/);
  });

  test('that is not a JPEG at all is refused', () => {
    const files = {
      png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 1, 0],
      gif: [...encoder.encode('GIF89a'), 0, 1, 0, 1, 0x80, 0, 0],
      webp: [...encoder.encode('RIFF'), 26, 0, 0, 0, ...encoder.encode('WEBPVP8 '), 0, 0, 0, 0],
      svg: [...encoder.encode('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><script>alert(1)</script></svg>')],
      html: [...encoder.encode('<!doctype html><script>alert(document.cookie)</script>')],
      noise: Array.from({ length: 4096 }, (_, index) => (index * 151 + 7) % 256),
    };
    for (const [kind, bytes] of Object.entries(files)) {
      assert.match(refusal(base64(new Uint8Array(bytes))), /isn't a photo we can use/, kind);
    }
  });

  test('that is damaged or cut short is refused', () => {
    const photo = fixture('clean-256.jpg');
    for (const damaged of [photo.subarray(0, photo.length / 2), photo.subarray(0, photo.length - 1), new Uint8Array([...photo, 0x00])]) {
      assert.match(refusal(base64(damaged)), /damaged or incomplete/);
    }
  });

  test('that is missing, empty, not text or not base64 is refused', () => {
    for (const value of [undefined, null, '', 'data:image/jpeg;base64,']) assert.equal(refusal(value), 'Choose a photo first.', String(value));
    for (const value of [42, true, ['/9j/'], { data: '/9j/' }, 'not base64!', '/9j-_A', 'data:image/jpeg,/9j/4AAQ']) {
      assert.match(refusal(value), /didn't come through/, JSON.stringify(value));
    }
  });
});
