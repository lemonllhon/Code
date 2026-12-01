import { open } from "node:fs/promises";

const THIN_MAGICS = new Map([
  [0xfeedface, { size: 28, littleEndian: false }],
  [0xcefaedfe, { size: 28, littleEndian: true }],
  [0xfeedfacf, { size: 32, littleEndian: false }],
  [0xcffaedfe, { size: 32, littleEndian: true }],
]);
const FAT_MAGICS = new Map([
  [0xcafebabe, { entrySize: 20, littleEndian: false }],
  [0xbebafeca, { entrySize: 20, littleEndian: true }],
  [0xcafebabf, { entrySize: 32, littleEndian: false }],
  [0xbfbafeca, { entrySize: 32, littleEndian: true }],
]);
const X86_64_SUBTYPES = new Map([
  [3, "x86_64"],
  [8, "x86_64h"],
]);
const ARM64_SUBTYPES = new Map([
  [0, "arm64"],
  [1, "arm64v8"],
  [2, "arm64e"],
]);
const FAT_HEADER_SIZE = 8;
const CPU_SUBTYPE_MASK = 0x00ffffff;

function invalidHeader() {
  return new Error("Computer Use Helper executable has an invalid Mach-O header.");
}

async function readHeader(file, offset, length) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.read(buffer, 0, length, offset);
  if (bytesRead !== length) throw invalidHeader();
  return buffer;
}

async function readThinSlice(file, offset, length) {
  if (length < 28) throw invalidHeader();
  const header = await readHeader(file, offset, 12);
  const format = THIN_MAGICS.get(header.readUInt32BE(0));
  if (!format || length < format.size) throw invalidHeader();
  const read = format.littleEndian ? "readUInt32LE" : "readUInt32BE";
  const cpu = header[read](4);
  const subtype = header[read](8) & CPU_SUBTYPE_MASK;
  const subtypes =
    cpu === 0x01000007 ? X86_64_SUBTYPES : cpu === 0x0100000c ? ARM64_SUBTYPES : null;
  if (subtypes && format.size !== 32) throw invalidHeader();
  return { cpu, subtype, arch: subtypes?.get(subtype) };
}

async function readFatSlices(file, size, header, { entrySize, littleEndian }) {
  const read = littleEndian ? "readUInt32LE" : "readUInt32BE";
  const read64 = littleEndian ? "readBigUInt64LE" : "readBigUInt64BE";
  const count = header[read](4);
  const tableEnd = FAT_HEADER_SIZE + count * entrySize;
  if (count === 0 || tableEnd > size) throw invalidHeader();

  const archs = [];
  for (let position = FAT_HEADER_SIZE; position < tableEnd; position += entrySize) {
    const entry = await readHeader(file, position, entrySize);
    const offset = entrySize === 32 ? Number(entry[read64](8)) : entry[read](8);
    const length = entrySize === 32 ? Number(entry[read64](16)) : entry[read](12);
    if (offset < tableEnd || length > size - offset) throw invalidHeader();
    const slice = await readThinSlice(file, offset, length);
    if (slice.cpu !== entry[read](0) || slice.subtype !== (entry[read](4) & CPU_SUBTYPE_MASK)) {
      throw invalidHeader();
    }
    if (slice.arch) archs.push(slice.arch);
  }
  return archs;
}

export async function readMacExecutableArchs(executablePath) {
  // 普通安装环境的 /usr/bin/lipo 可能只是开发工具入口。直接读取已定位文件的头部，避免启动 Helper 依赖 Xcode。
  const file = await open(executablePath, "r");
  try {
    const { size } = await file.stat();
    if (!Number.isSafeInteger(size) || size < FAT_HEADER_SIZE) throw invalidHeader();
    const header = await readHeader(file, 0, FAT_HEADER_SIZE);
    const fat = FAT_MAGICS.get(header.readUInt32BE(0));
    if (fat) return await readFatSlices(file, size, header, fat);
    const { arch } = await readThinSlice(file, 0, size);
    return arch ? [arch] : [];
  } finally {
    await file.close();
  }
}
