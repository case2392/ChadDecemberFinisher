// What a profile photo has to be. The app's crop screen always produces an acceptable
// one, but the server takes nothing on trust: every upload is decoded and its JPEG
// structure walked here before anything is stored. Refusals name the field "image"
// and are written for the person who chose the photo.

import { decodeBase64, encodeBase64 } from './base64.js';
import { JpegError, inspectJpeg } from './jpeg.js';
import { ValidationError } from './validate.js';

export const AVATAR_FIELD = 'image';
/** The largest photo stored, in bytes after decoding: 100 KB. */
export const AVATAR_MAX_BYTES = 100 * 1024;
/** Photos are square, with sides of this many pixels at least and at most. */
export const AVATAR_MIN_SIDE = 64;
export const AVATAR_MAX_SIDE = 512;
/** The request body limit of the upload route: room for 100 KB as base64 in JSON. */
export const AVATAR_REQUEST_BYTES = 200 * 1024;

// APP1 holds Exif and XMP, where a phone writes the GPS position a photo was taken at;
// APP13 holds IPTC data, which can name the place. The crop screen draws the photo
// onto a canvas, so what it uploads carries neither.
const METADATA_SEGMENTS = [1, 13];
const DATA_URL_PREFIX = /^data:[^,]*;base64,/i;

const MESSAGES = {
  missing: 'Choose a photo first.',
  unreadable: "That photo didn't come through properly. Please choose it again.",
  tooLarge: 'That photo is too large. Choose it again and use the crop screen, which makes it small enough.',
  notAPhoto: "That file isn't a photo we can use. Choose a photo and fit it to the circle on the crop screen.",
  damaged: 'That photo seems to be damaged or incomplete. Please choose it again.',
  metadata: 'That photo still carries details from the camera, such as where it was taken. Use the crop screen, which removes them, and try again.',
  tooSmall: 'That photo is too small to fill the circle. Choose a larger photo.',
  wrongShape: `The photo has to be square and at most ${AVATAR_MAX_SIDE} pixels wide. Use the crop screen, which makes it the right shape and size.`,
};

const refuse = (key) => new ValidationError(AVATAR_FIELD, MESSAGES[key]);

function inspect(bytes) {
  try {
    return inspectJpeg(bytes);
  } catch (error) {
    if (!(error instanceof JpegError)) throw error;
    throw refuse(error.reason === 'not_jpeg' ? 'notAPhoto' : 'damaged');
  }
}

/**
 * Checks an uploaded photo: base64 text, optionally behind a data: URL prefix, of a
 * baseline or progressive JPEG of at most 100 KB, square, 64 to 512 pixels wide, with
 * no Exif, XMP or IPTC segment. Returns `{ bytes, base64 }`: the decoded file and the
 * same bytes as plain base64, the form in which it is stored. Throws a ValidationError
 * for the "image" field otherwise.
 */
export function cleanAvatarImage(value) {
  if (value === undefined || value === null || value === '') throw refuse('missing');
  if (typeof value !== 'string') throw refuse('unreadable');
  const bytes = decodeBase64(value.replace(DATA_URL_PREFIX, ''));
  if (bytes === null) throw refuse('unreadable');
  if (bytes.length === 0) throw refuse('missing');
  if (bytes.length > AVATAR_MAX_BYTES) throw refuse('tooLarge');

  const jpeg = inspect(bytes);
  if (jpeg.encoding === 'other') throw refuse('notAPhoto');
  if (jpeg.appSegments.some((segment) => METADATA_SEGMENTS.includes(segment))) throw refuse('metadata');
  if (Math.min(jpeg.width, jpeg.height) < AVATAR_MIN_SIDE) throw refuse('tooSmall');
  if (jpeg.width !== jpeg.height || jpeg.width > AVATAR_MAX_SIDE) throw refuse('wrongShape');
  return { bytes, base64: encodeBase64(bytes) };
}
