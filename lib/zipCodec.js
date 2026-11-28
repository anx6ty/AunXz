'use strict';

const zlib = require('node:zlib');
const crypto = require('node:crypto');

const MAX_ARCHIVE_BYTES = 5 * 1024 * 1024;
const MAX_ENTRIES = 64;
const MAX_ENTRY_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED = 8 * 1024 * 1024;
const MAX_COMPRESSION_RATIO = 50;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function validateEntryPath(rawPath) {
  const name = String(rawPath || '');
  if (!name || name.length > 240) {
    throw new Error('Archive entry path is empty or too long.');
  }
  if (name.includes('\0') || name.includes('\\') || name.startsWith('/')) {
    throw new Error(`Unsafe archive path rejected: ${name}`);
  }
  const parts = name.split('/');
  if (parts.some(p => !p || p === '.' || p === '..')) {
    throw new Error(`Path traversal rejected in archive entry: ${name}`);
  }
  return name;
}

function createZip(entries) {
  if (!Array.isArray(entries) || !entries.length) {
    throw new Error('Cannot create an empty ZIP archive.');
  }
  if (entries.length > MAX_ENTRIES) {
    throw new Error(`Too many archive entries (max ${MAX_ENTRIES}).`);
  }

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const item of entries) {
    const name = validateEntryPath(item.name);
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.isBuffer(item.data)
      ? item.data
      : Buffer.from(String(item.data ?? ''), 'utf8');

    if (dataBuf.length > MAX_ENTRY_BYTES) {
      throw new Error(`Entry ${name} exceeds max size (${MAX_ENTRY_BYTES} bytes).`);
    }

    const crc = crc32(dataBuf);
    const compressed = zlib.deflateRawSync(dataBuf, { level: 6 });

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0); // local file header
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10); // mod time
    local.writeUInt16LE(0x5421, 12); // mod date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, compressed);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0); // central dir header
    central.writeUInt16LE(20, 4); // made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8); // UTF-8
    central.writeUInt16LE(8, 10); // deflate
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x5421, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    centralParts.push(central);
    offset += local.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function readZip(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    throw new Error('Archive payload must be a Buffer.');
  }
  if (buffer.length < 22 || buffer.length > MAX_ARCHIVE_BYTES) {
    throw new Error(`Archive size must be between 22 and ${MAX_ARCHIVE_BYTES} bytes.`);
  }

  let eocdOffset = -1;
  const minOffset = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP file: End of Central Directory signature not found.');
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries === 0 || totalEntries > MAX_ENTRIES) {
    throw new Error(`Archive entry count (${totalEntries}) is outside allowed bounds (1-${MAX_ENTRIES}).`);
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('Corrupt ZIP file: Central Directory exceeds archive bounds.');
  }

  const out = new Map();
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > eocdOffset || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Corrupt ZIP file: Invalid Central Directory entry.');
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const expectedCrc = buffer.readUInt32LE(cursor + 16);
    const compSize = buffer.readUInt32LE(cursor + 20);
    const uncompSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);

    const rawName = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (rawName.endsWith('/')) continue; // skip directory markers
    const name = validateEntryPath(rawName);
    if (out.has(name)) {
      throw new Error(`Duplicate archive entry rejected: ${name}`);
    }

    if (uncompSize > MAX_ENTRY_BYTES) {
      throw new Error(`Archive entry ${name} exceeds ${MAX_ENTRY_BYTES} bytes.`);
    }
    totalUncompressed += uncompSize;
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED) {
      throw new Error('Total uncompressed archive size exceeds safety limit.');
    }
    if (compSize > 0 && uncompSize / compSize > MAX_COMPRESSION_RATIO) {
      throw new Error(`Suspicious compression ratio rejected for ${name}.`);
    }

    if (localOffset + 30 > cdOffset || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`Corrupt local file header for ${name}.`);
    }
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > cdOffset) {
      throw new Error(`Corrupt entry bounds for ${name}.`);
    }

    const compressedSlice = buffer.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      data = Buffer.from(compressedSlice);
    } else if (method === 8) {
      data = zlib.inflateRawSync(compressedSlice, { maxOutputLength: MAX_ENTRY_BYTES });
    } else {
      throw new Error(`Unsupported compression method (${method}) for ${name}.`);
    }

    if (data.length !== uncompSize) {
      throw new Error(`Size mismatch for ${name}.`);
    }
    if (crc32(data) !== expectedCrc) {
      throw new Error(`CRC-32 mismatch for ${name}.`);
    }

    out.set(name, data);
  }

  return out;
}

module.exports = {
  createZip,
  readZip,
  crc32,
  sha256,
  validateEntryPath,
  MAX_ARCHIVE_BYTES,
  MAX_ENTRIES,
  MAX_ENTRY_BYTES
};
