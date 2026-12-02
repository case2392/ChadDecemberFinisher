// Reads the structure of a JPEG file without decoding the picture: it walks the
// segments from the start-of-image marker to the end-of-image marker and reports the
// frame size, the kind of encoding and which application segments are present.
//
// A JPEG is a sequence of segments, each a 0xFF byte, a marker byte and, for all but a
// few markers, a two-byte big-endian length that counts itself and the segment's
// content. After a start-of-scan segment comes entropy-coded image data of no stated
// length, which ends at the next marker; inside it a 0xFF data byte is written as
// FF 00, and FF D0 to FF D7 are restart markers that belong to the data.

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const FIRST_APP = 0xe0;
const LAST_APP = 0xef;

// Start-of-frame markers are 0xC0 to 0xCF except these three, which share the range.
const NOT_FRAMES = new Set([0xc4 /* Huffman tables */, 0xc8 /* reserved */, 0xcc /* arithmetic conditioning */]);
const ENCODINGS = { 0xc0: 'baseline', 0xc2: 'progressive' };

/**
 * Why a file is not a well-formed JPEG. `reason` is one of:
 * - `not_jpeg`: it does not start like a JPEG;
 * - `truncated`: it ends before its last segment or its image data does;
 * - `trailing_data`: something follows the end-of-image marker;
 * - `malformed`: the segments do not fit together.
 */
export class JpegError extends Error {
  constructor(reason, detail) {
    super(`${reason}: ${detail}`);
    this.name = 'JpegError';
    this.reason = reason;
  }
}

const isFrameMarker = (marker) => marker >= 0xc0 && marker <= 0xcf && !NOT_FRAMES.has(marker);
const isRestartMarker = (marker) => marker >= 0xd0 && marker <= 0xd7;
const readUint16 = (bytes, offset) => (bytes[offset] << 8) | bytes[offset + 1];

/** The frame header: precision, height, width, then three bytes per component. */
function readFrame(bytes, marker, start, end) {
  const components = end - start >= 6 ? bytes[start + 5] : 0;
  if (components === 0 || end - start !== 6 + 3 * components) {
    throw new JpegError('malformed', 'the frame header has the wrong length');
  }
  const height = readUint16(bytes, start + 1);
  const width = readUint16(bytes, start + 3);
  // A height of 0 is defined later in the file (DNL), which nothing here supports.
  if (width === 0 || height === 0) throw new JpegError('malformed', 'the frame has no size');
  return { width, height, encoding: ENCODINGS[marker] ?? 'other' };
}

/**
 * Where the entropy-coded data that starts at `offset` ends: the position of the
 * marker that follows it. Only the 0xFF bytes are visited, found with the native
 * indexOf, so the cost does not grow with the size of the picture.
 */
function endOfScanData(bytes, offset) {
  let position = offset;
  for (;;) {
    const found = bytes.indexOf(0xff, position);
    if (found === -1 || found + 1 >= bytes.length) throw new JpegError('truncated', 'the image data has no end');
    const next = bytes[found + 1];
    if (next === 0x00 || isRestartMarker(next)) position = found + 2;
    else if (next === 0xff) position = found + 1; // a fill byte in front of a marker
    else return found;
  }
}

/**
 * Inspects `bytes` (a Uint8Array) and returns
 * `{ width, height, encoding, appSegments }`: the frame size in pixels, `encoding`
 * 'baseline', 'progressive' or 'other' (lossless, hierarchical, arithmetic-coded…),
 * and the numbers n of the APPn segments present, in file order (APP0 holds JFIF,
 * APP1 Exif and XMP, APP2 a colour profile, APP13 Photoshop and IPTC data).
 * Throws a JpegError unless the file is one well-formed JPEG image and nothing else:
 * it starts FF D8 FF, has a frame header before its image data, and ends with the end-
 * of-image marker FF D9 that closes the last segment.
 */
export function inspectJpeg(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== SOI || bytes[2] !== 0xff) {
    throw new JpegError('not_jpeg', 'it does not start with a start-of-image marker');
  }

  let frame = null;
  let scans = 0;
  const appSegments = [];
  let offset = 2;
  for (;;) {
    if (offset >= bytes.length) throw new JpegError('truncated', 'it ends where a marker should be');
    if (bytes[offset] !== 0xff) throw new JpegError('malformed', `no marker at byte ${offset}`);
    while (bytes[offset] === 0xff) offset++; // fill bytes may precede a marker
    if (offset >= bytes.length) throw new JpegError('truncated', 'it ends inside a marker');
    const marker = bytes[offset++];

    if (marker === EOI) {
      if (scans === 0) throw new JpegError('malformed', 'it ends before any image data');
      if (offset !== bytes.length) throw new JpegError('trailing_data', 'something follows the end-of-image marker');
      return { width: frame.width, height: frame.height, encoding: frame.encoding, appSegments };
    }
    // Markers without a length belong inside image data, or only at the very start.
    if (marker === 0x00 || marker === 0x01 || marker === SOI || isRestartMarker(marker)) {
      throw new JpegError('malformed', `marker ${marker.toString(16)} outside image data`);
    }

    if (offset + 2 > bytes.length) throw new JpegError('truncated', 'it ends inside a segment length');
    const length = readUint16(bytes, offset);
    if (length < 2) throw new JpegError('malformed', 'a segment is shorter than its own length field');
    const start = offset + 2;
    const end = offset + length;
    if (end > bytes.length) throw new JpegError('truncated', 'a segment runs past the end');

    if (marker >= FIRST_APP && marker <= LAST_APP) {
      appSegments.push(marker - FIRST_APP);
    } else if (isFrameMarker(marker)) {
      if (frame) throw new JpegError('malformed', 'there is more than one frame');
      frame = readFrame(bytes, marker, start, end);
    } else if (marker === SOS) {
      if (!frame) throw new JpegError('malformed', 'image data comes before the frame header');
      scans += 1;
      offset = endOfScanData(bytes, end);
      continue;
    }
    offset = end;
  }
}
