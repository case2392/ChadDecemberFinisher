// Makes the JPEG files in this directory. They were made once and are committed; run
// this again only to change them:
//
//   node tests/fixtures/avatars/make-fixtures.cjs
//
// Chromium (through the globally installed Playwright library) draws each picture on a
// canvas and encodes it with canvas.toDataURL('image/jpeg', 0.86), as the app's crop
// screen does. Two are then changed with Node: exif-256.jpg gets an Exif segment
// spliced in, and progressive-256.jpg is clean-256.jpg re-encoded as a progressive
// JPEG by ImageMagick (`convert -interlace JPEG -strip`), which must be installed.

const { execFileSync } = require('node:child_process');
const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const QUALITY = 0.86;
const FIXTURES = [
  { file: 'clean-256.jpg', width: 256, height: 256, colours: ['#2747d6', '#8ea2f2'] },
  { file: 'clean-256-amber.jpg', width: 256, height: 256, colours: ['#b26a00', '#f2c36b'] },
  { file: 'clean-256-pine.jpg', width: 256, height: 256, colours: ['#1f5e4b', '#86c2a8'] },
  { file: 'wide-320x256.jpg', width: 320, height: 256, colours: ['#2747d6', '#8ea2f2'] },
  { file: 'tiny-32.jpg', width: 32, height: 32, colours: ['#2747d6', '#8ea2f2'] },
  { file: 'large-600.jpg', width: 600, height: 600, colours: ['#2747d6', '#8ea2f2'] },
];

/** Runs in the page: a head-and-shoulders silhouette on a gradient, with a little grain so it encodes like a photo. */
function draw({ width, height, colours, quality }) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  const gradient = context.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, colours[0]);
  gradient.addColorStop(1, colours[1]);
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, height);
  const size = Math.min(width, height);
  context.fillStyle = '#f7f1e6';
  context.beginPath();
  context.arc(width / 2, height * 0.42, size * 0.2, 0, Math.PI * 2);
  context.fill();
  context.beginPath();
  context.ellipse(width / 2, height * 1.02, size * 0.38, size * 0.36, 0, 0, Math.PI * 2);
  context.fill();
  const pixels = context.getImageData(0, 0, width, height);
  let seed = 7;
  for (let index = 0; index < pixels.data.length; index += 4) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const grain = (seed % 17) - 8;
    for (let channel = 0; channel < 3; channel++) pixels.data[index + channel] += grain;
  }
  context.putImageData(pixels, 0, 0);
  return canvas.toDataURL('image/jpeg', quality).split(',')[1];
}

/**
 * An Exif segment of the kind a phone writes, cut down to the GPS position (41° 52′ N,
 * 87° 37′ W): big-endian TIFF, IFD0 pointing at a GPS IFD with four entries.
 */
function exifSegment() {
  const tiff = Buffer.alloc(8 + 18 + 54 + 48);
  tiff.write('MM', 0, 'latin1');
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  // IFD0: one entry, GPSInfo (0x8825, LONG) → the GPS IFD at offset 26.
  tiff.writeUInt16BE(1, 8);
  tiff.writeUInt16BE(0x8825, 10);
  tiff.writeUInt16BE(4, 12);
  tiff.writeUInt32BE(1, 14);
  tiff.writeUInt32BE(26, 18);
  tiff.writeUInt32BE(0, 22);
  // GPS IFD at 26: four entries; the rationals follow it at 80 and 104.
  const entries = [
    [0x0001, 2, 2, Buffer.from('N\0\0\0', 'latin1').readUInt32BE(0)],
    [0x0002, 5, 3, 80],
    [0x0003, 2, 2, Buffer.from('W\0\0\0', 'latin1').readUInt32BE(0)],
    [0x0004, 5, 3, 104],
  ];
  tiff.writeUInt16BE(entries.length, 26);
  entries.forEach(([tag, type, count, value], index) => {
    const at = 28 + index * 12;
    tiff.writeUInt16BE(tag, at);
    tiff.writeUInt16BE(type, at + 2);
    tiff.writeUInt32BE(count, at + 4);
    tiff.writeUInt32BE(value, at + 8);
  });
  tiff.writeUInt32BE(0, 76);
  [[41, 1], [52, 1], [0, 1], [87, 1], [37, 1], [0, 1]].forEach(([numerator, denominator], index) => {
    tiff.writeUInt32BE(numerator, 80 + index * 8);
    tiff.writeUInt32BE(denominator, 84 + index * 8);
  });
  const content = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const header = Buffer.from([0xff, 0xe1, 0, 0]);
  header.writeUInt16BE(content.length + 2, 2);
  return Buffer.concat([header, content]);
}

/** `jpeg` with `segment` inserted after its JFIF segment, where a camera puts Exif. */
function spliceAfterApp0(jpeg, segment) {
  if (jpeg[2] !== 0xff || jpeg[3] !== 0xe0) throw new Error('expected a JFIF segment after the start of the image');
  const afterApp0 = 4 + jpeg.readUInt16BE(4);
  return Buffer.concat([jpeg.subarray(0, afterApp0), segment, jpeg.subarray(afterApp0)]);
}

async function main() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const fixture of FIXTURES) {
      const base64 = await page.evaluate(draw, { ...fixture, quality: QUALITY });
      writeFileSync(path.join(__dirname, fixture.file), Buffer.from(base64, 'base64'));
    }
  } finally {
    await browser.close();
  }
  const clean = path.join(__dirname, 'clean-256.jpg');
  writeFileSync(path.join(__dirname, 'exif-256.jpg'), spliceAfterApp0(readFileSync(clean), exifSegment()));
  execFileSync('convert', [clean, '-interlace', 'JPEG', '-strip', path.join(__dirname, 'progressive-256.jpg')]);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
