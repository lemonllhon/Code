import { createHash } from "node:crypto";

function requireRange(offset, size, length, label) {
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(size) ||
    offset < 0 ||
    size < 0 ||
    offset > length - size
  ) {
    throw new Error(`Invalid Mach-O ${label} range`);
  }
}

function uint64(bytes, offset, littleEndian = true) {
  const value = Number(
    littleEndian ? bytes.readBigUInt64LE(offset) : bytes.readBigUInt64BE(offset),
  );
  if (!Number.isSafeInteger(value)) throw new Error("Invalid Mach-O 64-bit range");
  return value;
}

function string(bytes, offset, size) {
  const end = bytes.indexOf(0, offset);
  return bytes.toString("utf8", offset, end >= offset && end < offset + size ? end : offset + size);
}

function formatUuid(bytes) {
  const hex = bytes.toString("hex").toUpperCase();
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

function readSlice(bytes, base, length) {
  requireRange(base, length, bytes.length, "slice");
  requireRange(0, 32, length, "header");
  const slice = bytes.subarray(base, base + length);
  if (slice.readUInt32LE(0) !== 0xfeedfacf || slice.readUInt32LE(12) !== 2) {
    throw new Error("Expected a 64-bit little-endian Mach-O executable");
  }
  const cpu = slice.readUInt32LE(4);
  if (![0x1000007, 0x100000c].includes(cpu)) throw new Error("Unsupported Mach-O CPU");
  const subtype = slice.readUInt32LE(8);
  const commandCount = slice.readUInt32LE(16);
  const commandSize = slice.readUInt32LE(20);
  requireRange(32, commandSize, length, "load command");
  if (commandCount > commandSize / 8) throw new Error("Invalid Mach-O command count");
  const commandEnd = 32 + commandSize;
  const sections = [];
  let uuidOffset;
  let signature;
  let cursor = 32;
  for (let i = 0; i < commandCount; i++) {
    requireRange(cursor, 8, commandEnd, "load command");
    const command = slice.readUInt32LE(cursor);
    const size = slice.readUInt32LE(cursor + 4);
    if (size < 8 || size % 8 !== 0) throw new Error("Invalid Mach-O load command size");
    requireRange(cursor, size, commandEnd, "load command");
    if (command === 0x1b) {
      if (uuidOffset !== undefined) throw new Error("Invalid Mach-O duplicate LC_UUID");
      if (size !== 24) throw new Error("Invalid Mach-O LC_UUID size");
      uuidOffset = base + cursor + 8;
    } else if (command === 0x19) {
      readSections(slice, cursor, size, commandEnd, base, sections);
    } else if (command === 0x1d) {
      if (signature || size !== 16) throw new Error("Invalid Mach-O signature command");
      signature = {
        offset: base + slice.readUInt32LE(cursor + 8),
        size: slice.readUInt32LE(cursor + 12),
      };
      requireRange(signature.offset - base, signature.size, length, "signature");
    }
    cursor += size;
  }
  if (cursor !== commandEnd) throw new Error("Invalid Mach-O load command extent");
  if (uuidOffset === undefined) throw new Error("Mach-O is missing LC_UUID");
  if (sections.length === 0) throw new Error("Mach-O has no native sections");
  return { cpu, subtype, uuidOffset, signature, sections };
}

function readSections(slice, cursor, commandSize, commandEnd, base, sections) {
  if (commandSize < 72) throw new Error("Invalid Mach-O segment command");
  const count = slice.readUInt32LE(cursor + 64);
  if (commandSize !== 72 + count * 80) throw new Error("Invalid Mach-O section table");
  const segmentName = string(slice, cursor + 8, 16);
  const segmentOffset = uint64(slice, cursor + 40);
  const segmentSize = uint64(slice, cursor + 48);
  requireRange(segmentOffset, segmentSize, slice.length, "segment");
  for (let i = 0; i < count; i++) {
    const at = cursor + 72 + i * 80;
    const name = string(slice, at, 16);
    const size = uint64(slice, at + 40);
    const offset = slice.readUInt32LE(at + 48);
    const flags = slice.readUInt32LE(at + 64);
    if (size === 0 || [1, 0xc, 0x12].includes(flags & 0xff)) continue;
    requireRange(offset, size, slice.length, "section");
    if (
      offset < commandEnd ||
      offset < segmentOffset ||
      offset + size > segmentOffset + segmentSize
    ) {
      throw new Error("Invalid Mach-O native section extent");
    }
    // codesign 会改写 load commands 与 __LINKEDIT 中的签名；只以原生 section 派生，
    // 避免二次准备或重新签名时把已生成的 UUID/签名当作新输入，导致身份持续漂移。
    if (segmentName !== "__LINKEDIT")
      sections.push({ name, segmentName, flags, offset: base + offset, size });
  }
}

function readSlices(bytes) {
  requireRange(0, 4, bytes.length, "magic");
  const magic = bytes.readUInt32BE(0);
  if (magic === 0xcffaedfe) return [readSlice(bytes, 0, bytes.length)];
  if (![0xcafebabe, 0xcafebabf, 0xbebafeca, 0xbfbafeca].includes(magic)) {
    throw new Error("Invalid Mach-O magic");
  }
  requireRange(0, 8, bytes.length, "fat header");
  const littleEndian = [0xbebafeca, 0xbfbafeca].includes(magic);
  const wide = [0xcafebabf, 0xbfbafeca].includes(magic);
  const read32 = (at) => (littleEndian ? bytes.readUInt32LE(at) : bytes.readUInt32BE(at));
  const count = read32(4);
  if (count < 1 || count > 2) throw new Error("Invalid Mach-O CPU slice count");
  const entrySize = wide ? 32 : 20;
  const tableEnd = 8 + count * entrySize;
  requireRange(0, tableEnd, bytes.length, "fat table");
  const ranges = [];
  const cpus = new Set();
  const slices = [];
  for (let i = 0; i < count; i++) {
    const at = 8 + i * entrySize;
    const cpu = read32(at);
    if (cpus.has(cpu)) throw new Error("Invalid Mach-O duplicate CPU slice");
    cpus.add(cpu);
    const offset = wide ? uint64(bytes, at + 8, littleEndian) : read32(at + 8);
    const size = wide ? uint64(bytes, at + 16, littleEndian) : read32(at + 12);
    requireRange(offset, size, bytes.length, "fat slice");
    if (
      offset < tableEnd ||
      ranges.some((r) => offset < r.offset + r.size && r.offset < offset + size)
    ) {
      throw new Error("Invalid Mach-O overlapping slice");
    }
    ranges.push({ offset, size });
    const slice = readSlice(bytes, offset, size);
    if (slice.cpu !== cpu || slice.subtype !== read32(at + 4))
      throw new Error("Mach-O CPU slice mismatch");
    slices.push(slice);
  }
  return slices;
}

function deriveUuid(bytes, slice, { appId, bundleId }) {
  if (!appId || !bundleId)
    throw new Error("Mach-O UUID requires application and launcher Bundle IDs");
  const hash = createHash("sha256");
  hash.update(
    JSON.stringify(["lcode-macos-launcher-uuid-v1", appId, bundleId, slice.cpu, slice.subtype]),
  );
  for (const section of slice.sections) {
    hash.update(JSON.stringify([section.segmentName, section.name, section.flags, section.size]));
    hash.update(bytes.subarray(section.offset, section.offset + section.size));
  }
  const uuid = hash.digest().subarray(0, 16);
  uuid[6] = (uuid[6] & 0xf) | 0x80;
  uuid[8] = (uuid[8] & 0x3f) | 0x80;
  return uuid;
}

export function prepareMacLauncher(bytes, identity) {
  const slices = readSlices(bytes);
  const prepared = Buffer.from(bytes);
  for (const slice of slices) deriveUuid(bytes, slice, identity).copy(prepared, slice.uuidOffset);
  return prepared;
}

function verifyCodeDirectories(bytes, slice, bundleId, requireAdhoc) {
  const signature = slice.signature;
  if (!signature || signature.size < 12) throw new Error("Missing Mach-O signature");
  const region = bytes.subarray(signature.offset, signature.offset + signature.size);
  const length = region.readUInt32BE(4);
  if (region.readUInt32BE(0) !== 0xfade0cc0 || length < 12 || length > region.length)
    throw new Error("Invalid Mach-O signature superblob");
  const blob = region.subarray(0, length);
  const count = blob.readUInt32BE(8);
  requireRange(12, count * 8, blob.length, "signature index");
  let primary = false;
  for (let i = 0; i < count; i++) {
    const slot = blob.readUInt32BE(12 + i * 8);
    const offset = blob.readUInt32BE(16 + i * 8);
    requireRange(offset, 8, blob.length, "signature blob");
    const size = blob.readUInt32BE(offset + 4);
    requireRange(offset, size, blob.length, "signature blob");
    if (blob.readUInt32BE(offset) !== 0xfade0c02) continue;
    if (size < 44) throw new Error("Invalid Mach-O signature CodeDirectory");
    const cd = blob.subarray(offset, offset + size);
    const identifierOffset = cd.readUInt32BE(20);
    const terminator = cd.indexOf(0, identifierOffset);
    if (
      identifierOffset < 44 ||
      terminator < identifierOffset ||
      string(cd, identifierOffset, cd.length - identifierOffset) !== bundleId
    ) {
      throw new Error(`Mach-O signature Identifier must equal ${bundleId}`);
    }
    if (requireAdhoc && !(cd.readUInt32BE(12) & 2))
      throw new Error("Mach-O signature must be ad-hoc");
    if (slot === 0) primary = true;
  }
  if (!primary) throw new Error("Missing primary Mach-O signature CodeDirectory");
}

export function verifyMacLauncher(bytes, identity, { requireAdhoc = true } = {}) {
  return readSlices(bytes).map((slice) => {
    const expected = deriveUuid(bytes, slice, identity);
    if (!bytes.subarray(slice.uuidOffset, slice.uuidOffset + 16).equals(expected)) {
      throw new Error(`Mach-O UUID does not match ${identity.bundleId}`);
    }
    verifyCodeDirectories(bytes, slice, identity.bundleId, requireAdhoc);
    return { cpu: slice.cpu, subtype: slice.subtype, uuid: formatUuid(expected) };
  });
}
