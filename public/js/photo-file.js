// Turning the picture someone chose into the file the server keeps: decoded upright,
// cut to the framed square, drawn at 256 × 256 and encoded as a JPEG of at most 100 KB
// that carries nothing but the picture.
//
// Phones are the reason for most of what is here. A phone photo can be 12 megapixels
// and lying on its side with an Exif note saying which way is up; Safari limits how much
// canvas a page may hold; and the photo's Exif segment can say where it was taken.

export const PHOTO_SIZE = 256;
export const MAX_PHOTO_BYTES = 102_400;
export const MIN_PHOTO_SIDE = 64;

/** Qualities tried in turn until the file is small enough; the first nearly always is. */
const QUALITIES = [0.86, 0.8, 0.72, 0.64, 0.56, 0.48, 0.4, 0.3];
/**
 * The largest canvas the photo is kept in while it is framed: about 4 megapixels.
 * iOS refuses canvases much larger than 16 megapixels and runs out of canvas memory
 * well before that on older phones; 4 is plenty for a 256-pixel result.
 */
const MAX_WORKING_PIXELS = 4_000_000;
const MAX_WORKING_SIDE = 4096;

const UNREADABLE = "We couldn't open that file as a photo. Try another photo.";
const TOO_SMALL = 'That photo is too small to fill the circle. Choose a larger photo.';
const TOO_LARGE = "That photo couldn't be made small enough. Try another photo.";

/** A problem with the chosen picture itself, worded to be shown as it is. */
export class PhotoError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PhotoError';
  }
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/**
 * The <img> way, for a browser whose createImageBitmap is missing or refuses: a data:
 * URL, because the page's security policy allows images from this site and data: only.
 * Browsers turn an <img> upright by its Exif note, also when it is drawn on a canvas.
 */
async function decodeWithImage(file) {
  const image = new Image();
  image.src = await readAsDataUrl(file);
  await image.decode();
  return { image, width: image.naturalWidth, height: image.naturalHeight, release: () => image.removeAttribute('src') };
}

const fromBitmap = (bitmap) => ({ image: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close?.() });

/** Decodes `file` upright, trying the better ways first. Rejects when nothing can read it. */
async function decode(file) {
  const attempts = [];
  // Upright by the photo's own Exif note; an older browser may refuse the options.
  if (typeof createImageBitmap === 'function') attempts.push(async () => fromBitmap(await createImageBitmap(file, { imageOrientation: 'from-image' })));
  attempts.push(() => decodeWithImage(file));
  if (typeof createImageBitmap === 'function') attempts.push(async () => fromBitmap(await createImageBitmap(file)));
  for (const attempt of attempts) {
    try {
      const decoded = await attempt();
      if (decoded.width > 0 && decoded.height > 0) return decoded;
      decoded.release();
    } catch {
      // Try the next way.
    }
  }
  throw new PhotoError(UNREADABLE);
}

function canvasOf(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function smoothContext(canvas) {
  const context = canvas.getContext('2d');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  return context;
}

/** Gives a canvas's memory back at once instead of whenever it is collected (it counts against Safari's limit until then). */
export function releaseCanvas(canvas) {
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Reads the chosen picture into a canvas to frame it from: upright, and scaled down to
 * at most about 4 megapixels. Rejects with a PhotoError when the file is not a picture
 * this browser can read, or is too small to fill the circle.
 */
export async function readPhoto(file) {
  const decoded = await decode(file);
  try {
    const { width, height } = decoded;
    if (Math.min(width, height) < MIN_PHOTO_SIDE) throw new PhotoError(TOO_SMALL);
    const scale = Math.min(1, Math.sqrt(MAX_WORKING_PIXELS / (width * height)), MAX_WORKING_SIDE / Math.max(width, height));
    const canvas = canvasOf(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    smoothContext(canvas).drawImage(decoded.image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    decoded.release();
  }
}

/**
 * Cuts the square `rect` ({ x, y, side } in the canvas's pixels) out of `source` at
 * PHOTO_SIZE × PHOTO_SIZE. A big square is first halved step by step, because one jump
 * from, say, 1500 pixels to 256 drops most of the pixels instead of blending them.
 */
function drawSquare(source, rect, background) {
  let from = source;
  let { x, y, side } = rect;
  const steps = [];
  while (side > PHOTO_SIZE * 2) {
    const half = canvasOf(Math.ceil(side / 2), Math.ceil(side / 2));
    smoothContext(half).drawImage(from, x, y, side, side, 0, 0, half.width, half.height);
    steps.push(half);
    from = half;
    x = 0;
    y = 0;
    side = half.width;
  }
  const result = canvasOf(PHOTO_SIZE, PHOTO_SIZE);
  const context = smoothContext(result);
  // A picture with see-through parts (a PNG) would otherwise turn black there.
  context.fillStyle = background;
  context.fillRect(0, 0, PHOTO_SIZE, PHOTO_SIZE);
  context.drawImage(from, x, y, side, side, 0, 0, PHOTO_SIZE, PHOTO_SIZE);
  steps.forEach(releaseCanvas);
  return result;
}

function toJpeg(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new PhotoError(UNREADABLE))), 'image/jpeg', quality);
  });
}

const SOI = 0xd8;
const SOS = 0xda;
const APP1 = 0xe1;
const APP13 = 0xed;

/**
 * The JPEG without its APP1 (Exif, XMP) and APP13 (IPTC) segments, where a camera
 * writes where and when a picture was taken. Chromium's encoder writes neither, but the
 * encoders of other browsers may copy one in, and the server refuses any file that has
 * one. Only the segment headers before the image data are walked; anything unexpected
 * leaves the file as it is, for the server to judge.
 */
export function withoutMetadata(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== SOI) return bytes;
  const kept = [bytes.subarray(0, 2)];
  let offset = 2;
  while (offset + 4 <= bytes.length && bytes[offset] === 0xff) {
    const marker = bytes[offset + 1];
    if (marker === SOS) break;
    // Fill bytes and markers without a length do not belong here in a file a canvas wrote.
    if (marker === 0xff || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) return bytes;
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    const end = offset + 2 + length;
    if (length < 2 || end > bytes.length) return bytes;
    if (marker !== APP1 && marker !== APP13) kept.push(bytes.subarray(offset, end));
    offset = end;
  }
  if (kept.length === 1 || bytes[offset] !== 0xff) return bytes;
  kept.push(bytes.subarray(offset));
  const total = kept.reduce((sum, part) => sum + part.length, 0);
  if (total === bytes.length) return bytes;
  const clean = new Uint8Array(total);
  let at = 0;
  for (const part of kept) {
    clean.set(part, at);
    at += part.length;
  }
  return clean;
}

/**
 * The framed square as the JPEG to save: PHOTO_SIZE pixels square, no metadata, at most
 * MAX_PHOTO_BYTES. `background` fills anything see-through.
 */
export async function encodePhoto(source, rect, background) {
  const square = drawSquare(source, rect, background);
  try {
    for (const quality of QUALITIES) {
      const blob = await toJpeg(square, quality);
      const bytes = withoutMetadata(new Uint8Array(await blob.arrayBuffer()));
      if (bytes.length <= MAX_PHOTO_BYTES) return bytes;
    }
    throw new PhotoError(TOO_LARGE);
  } finally {
    releaseCanvas(square);
  }
}

/** Base64 of `bytes`, for the JSON body. */
export function toBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  const CHUNK = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
  }
  return btoa(binary);
}
