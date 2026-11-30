// A ZIP archive writer that stores its entries uncompressed: the container an .xlsx
// file needs, in a few dozen lines and without a compression library.

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_DIRECTORY = 0x06054b50;
const LOCAL_HEADER_SIZE = 30;
const CENTRAL_HEADER_SIZE = 46;
const END_SIZE = 22;
const VERSION = 20;
const STORED = 0;
// Entries carry a fixed timestamp (1 January 1980, the format's epoch) so the same
// input always produces the same bytes and no clock is needed.
const DOS_TIME = 0;
const DOS_DATE = (1 << 5) | 1;

const CRC_TABLE = new Uint32Array(256);
for (let index = 0; index < 256; index++) {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  CRC_TABLE[index] = value >>> 0;
}

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index++) crc = CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Builds a ZIP file from `[{ name, data }]`, where `name` is an ASCII path and `data` a
 * Uint8Array. Entries are written in the order given.
 */
export function zipStore(entries) {
  const files = entries.map(({ name, data }) => ({
    name: Uint8Array.from(name, (char) => char.charCodeAt(0)),
    data,
    crc: crc32(data),
  }));
  const dataSize = files.reduce((total, file) => total + LOCAL_HEADER_SIZE + file.name.length + file.data.length, 0);
  const directorySize = files.reduce((total, file) => total + CENTRAL_HEADER_SIZE + file.name.length, 0);
  const archive = new Uint8Array(dataSize + directorySize + END_SIZE);
  const view = new DataView(archive.buffer);

  // The fields a local header and a central directory entry have in common.
  const writeCommonFields = (offset, file) => {
    view.setUint16(offset, VERSION, true);
    view.setUint16(offset + 2, 0, true);
    view.setUint16(offset + 4, STORED, true);
    view.setUint16(offset + 6, DOS_TIME, true);
    view.setUint16(offset + 8, DOS_DATE, true);
    view.setUint32(offset + 10, file.crc, true);
    view.setUint32(offset + 14, file.data.length, true);
    view.setUint32(offset + 18, file.data.length, true);
    view.setUint16(offset + 22, file.name.length, true);
  };

  let offset = 0;
  for (const file of files) {
    file.offset = offset;
    view.setUint32(offset, LOCAL_HEADER, true);
    writeCommonFields(offset + 4, file);
    archive.set(file.name, offset + LOCAL_HEADER_SIZE);
    archive.set(file.data, offset + LOCAL_HEADER_SIZE + file.name.length);
    offset += LOCAL_HEADER_SIZE + file.name.length + file.data.length;
  }

  for (const file of files) {
    view.setUint32(offset, CENTRAL_HEADER, true);
    view.setUint16(offset + 4, VERSION, true);
    writeCommonFields(offset + 6, file);
    view.setUint32(offset + 42, file.offset, true);
    archive.set(file.name, offset + CENTRAL_HEADER_SIZE);
    offset += CENTRAL_HEADER_SIZE + file.name.length;
  }

  view.setUint32(offset, END_OF_DIRECTORY, true);
  view.setUint16(offset + 8, files.length, true);
  view.setUint16(offset + 10, files.length, true);
  view.setUint32(offset + 12, directorySize, true);
  view.setUint32(offset + 16, dataSize, true);
  return archive;
}
