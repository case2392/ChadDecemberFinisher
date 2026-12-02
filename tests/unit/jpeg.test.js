import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import { JpegError, inspectJpeg } from '../../src/lib/jpeg.js';

const fixture = (name) => new Uint8Array(readFileSync(new URL(`../fixtures/avatars/${name}`, import.meta.url)));

// A JPEG is put together here from its parts, so that each rule can be broken alone.
const uint16 = (value) => [value >> 8, value & 0xff];
const segment = (marker, content = []) => [0xff, marker, ...uint16(content.length + 2), ...content];
const app = (n, content = [0x41, 0x42, 0x43]) => segment(0xe0 + n, content);
const frame = (width, height, { marker = 0xc0, components = 3 } = {}) =>
  segment(marker, [8, ...uint16(height), ...uint16(width), components, ...Array(components * 3).fill(0x11)]);
const QUANTISATION = segment(0xdb, [0, ...Array(64).fill(1)]);
const HUFFMAN = segment(0xc4, [0, ...Array(16).fill(0)]);
const scan = (data = [0x12, 0x34, 0x56]) => [...segment(0xda, [1, 1, 0, 0, 0x3f, 0]), ...data];
const jpeg = (...parts) => new Uint8Array([0xff, 0xd8, ...parts.flat(), 0xff, 0xd9]);
const plain = () => jpeg(app(0), QUANTISATION, frame(128, 128), HUFFMAN, scan());

function refusal(bytes) {
  try {
    inspectJpeg(bytes);
  } catch (error) {
    assert.equal(error instanceof JpegError, true, String(error));
    return error.reason;
  }
  return assert.fail('expected the file to be refused');
}

describe('a well-formed JPEG', () => {
  test('reports its frame size, its encoding and its application segments', () => {
    assert.deepEqual(inspectJpeg(plain()), { width: 128, height: 128, encoding: 'baseline', appSegments: [0] });
    const wide = jpeg(app(0), app(2), frame(320, 200), HUFFMAN, scan(), app(14));
    assert.deepEqual(inspectJpeg(wide), { width: 320, height: 200, encoding: 'baseline', appSegments: [0, 2, 14] });
  });

  test('made by Chromium, as the crop screen makes it', () => {
    assert.deepEqual(inspectJpeg(fixture('clean-256.jpg')), { width: 256, height: 256, encoding: 'baseline', appSegments: [0, 2] });
    assert.deepEqual(inspectJpeg(fixture('wide-320x256.jpg')), { width: 320, height: 256, encoding: 'baseline', appSegments: [0, 2] });
    assert.deepEqual(inspectJpeg(fixture('large-600.jpg')).width, 600);
  });

  test('progressive, with several scans and tables between them', () => {
    assert.deepEqual(inspectJpeg(fixture('progressive-256.jpg')), { width: 256, height: 256, encoding: 'progressive', appSegments: [0] });
    const synthetic = jpeg(frame(64, 64, { marker: 0xc2 }), HUFFMAN, scan(), HUFFMAN, scan(), scan([0x01]));
    assert.equal(inspectJpeg(synthetic).encoding, 'progressive');
  });

  test('any other kind of frame is reported as "other"', () => {
    for (const marker of [0xc1, 0xc3, 0xc5, 0xc9, 0xca, 0xcf]) {
      assert.equal(inspectJpeg(jpeg(frame(64, 64, { marker }), scan())).encoding, 'other', marker.toString(16));
    }
  });

  test('an Exif segment is found wherever it is, also after the image data has begun', () => {
    assert.deepEqual(inspectJpeg(fixture('exif-256.jpg')).appSegments, [0, 1, 2]);
    const late = jpeg(frame(64, 64, { marker: 0xc2 }), scan(), app(1), scan());
    assert.deepEqual(inspectJpeg(late).appSegments, [1]);
  });

  test('image data may hold stuffed bytes, restart markers and fill bytes', () => {
    const data = [0x01, 0xff, 0x00, 0x02, 0xff, 0xd0, 0x03, 0xff, 0x00, 0xff, 0xd7, 0x04];
    assert.equal(inspectJpeg(jpeg(frame(64, 64), scan(data))).width, 64);
    // Fill bytes in front of a marker, inside the data and between segments.
    assert.equal(inspectJpeg(jpeg(frame(64, 64), scan([0x05, 0xff, 0xff, 0xff]))).width, 64);
    assert.equal(inspectJpeg(new Uint8Array([0xff, 0xd8, 0xff, ...frame(64, 64), ...scan(), 0xff, 0xd9])).width, 64);
  });

  test('image data of any length is skipped to the marker that ends it', () => {
    const large = jpeg(frame(512, 512), scan(Array(200_000).fill(0x55)));
    assert.equal(inspectJpeg(large).width, 512);
  });
});

describe('what is not a JPEG', () => {
  test('other kinds of file, text and noise', () => {
    const encoder = new TextEncoder();
    const others = {
      png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52],
      gif: [...encoder.encode('GIF89a'), 1, 0, 1, 0, 0, 0, 0],
      webp: [...encoder.encode('RIFF'), 26, 0, 0, 0, ...encoder.encode('WEBPVP8 ')],
      svg: [...encoder.encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
      html: [...encoder.encode('<!doctype html><title>x</title><script>alert(1)</script>')],
      noise: Array.from({ length: 300 }, (_, index) => (index * 151 + 7) % 256),
      empty: [],
      'start only': [0xff, 0xd8],
      'start of an older kind of file': [0xff, 0xd8, 0x00, 0x00, 0xff, 0xd9],
    };
    for (const [kind, bytes] of Object.entries(others)) assert.equal(refusal(new Uint8Array(bytes)), 'not_jpeg', kind);
    assert.equal(refusal(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), 'malformed', 'a start and an end with nothing between');
  });

  test('a JPEG start followed by something else', () => {
    const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
    assert.equal(refusal(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...html, 0xff, 0xd9])), 'truncated');
  });
});

describe('a damaged JPEG', () => {
  test('cut short anywhere is refused', () => {
    const whole = fixture('clean-256.jpg');
    for (const length of [3, 4, 20, 200, 600, whole.length / 2, whole.length - 3, whole.length - 2, whole.length - 1]) {
      assert.notEqual(refusal(whole.subarray(0, Math.floor(length))), undefined, `cut at ${length}`);
    }
    // Every cut of a small one, including the ones that happen to end in FF D9.
    const small = plain();
    for (let length = 3; length < small.length; length++) {
      assert.equal(['not_jpeg', 'truncated', 'malformed'].includes(refusal(small.subarray(0, length))), true, `cut at ${length}`);
    }
  });

  test('cut short and given an end-of-image marker back', () => {
    const whole = fixture('clean-256.jpg');
    const cut = new Uint8Array([...whole.subarray(0, 400), 0xff, 0xd9]);
    assert.equal(['truncated', 'malformed'].includes(refusal(cut)), true);
  });

  test('with something after the end', () => {
    const whole = fixture('clean-256.jpg');
    const html = new TextEncoder().encode('<script>alert(1)</script>');
    assert.equal(refusal(new Uint8Array([...whole, ...html, 0xff, 0xd9])), 'trailing_data');
    assert.equal(refusal(new Uint8Array([...whole, 0xff, 0xd9])), 'trailing_data');
  });

  test('a segment that claims more than there is, or less than its own length field', () => {
    const overlong = jpeg(frame(64, 64), [0xff, 0xe3, 0xff, 0xf0, 1, 2, 3], scan());
    assert.equal(refusal(overlong), 'truncated');
    for (const length of [0, 1]) {
      assert.equal(refusal(jpeg([0xff, 0xe0, 0, length], frame(64, 64), scan())), 'malformed', `length ${length}`);
    }
  });

  test('bytes where a marker should be', () => {
    assert.equal(refusal(jpeg(app(0), [0x00, 0x11], frame(64, 64), scan())), 'malformed');
  });

  test('markers that only belong inside image data', () => {
    for (const marker of [0x00, 0x01, 0xd0, 0xd7, 0xd8]) {
      assert.equal(refusal(jpeg([0xff, marker], frame(64, 64), scan())), 'malformed', marker.toString(16));
    }
  });

  test('image data before the frame, two frames, or no image data at all', () => {
    assert.equal(refusal(jpeg(scan(), frame(64, 64))), 'malformed');
    assert.equal(refusal(jpeg(frame(64, 64), frame(64, 64), scan())), 'malformed');
    assert.equal(refusal(jpeg(frame(64, 64))), 'malformed');
    assert.equal(refusal(jpeg(app(0))), 'malformed');
  });

  test('a frame header of the wrong length, or without a size', () => {
    assert.equal(refusal(jpeg(segment(0xc0, [8, 0, 64, 0, 64]), scan())), 'malformed');
    assert.equal(refusal(jpeg(segment(0xc0, [8, 0, 64, 0, 64, 3, 1, 1]), scan())), 'malformed');
    assert.equal(refusal(jpeg(frame(64, 64, { components: 0 }), scan())), 'malformed');
    assert.equal(refusal(jpeg(frame(64, 0), scan())), 'malformed');
    assert.equal(refusal(jpeg(frame(0, 64), scan())), 'malformed');
  });

  test('image data that never reaches a marker', () => {
    const start = [0xff, 0xd8, ...frame(64, 64)];
    assert.equal(refusal(new Uint8Array([...start, ...scan([1, 2, 3])])), 'truncated');
    assert.equal(refusal(new Uint8Array([...start, ...scan([1, 2, 0xff, 0x00])])), 'truncated');
    assert.equal(refusal(new Uint8Array([...start, ...scan([1, 2, 0xff])])), 'truncated');
  });

  test('segments that stop where the next marker should be', () => {
    assert.equal(refusal(new Uint8Array([0xff, 0xd8, ...app(0), ...frame(64, 64)])), 'truncated');
    assert.equal(refusal(new Uint8Array([0xff, 0xd8, ...app(0), 0xff, 0xff])), 'truncated');
  });
});
