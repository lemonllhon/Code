import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { defaultCuaHelperVerifierDependencies } from "../broker-server.js";

const X86_64 = 0x01000007;
const ARM64 = 0x0100000c;

function thin(cpu, subtype, littleEndian = true) {
  const buffer = Buffer.alloc(32);
  const write = littleEndian ? "writeUInt32LE" : "writeUInt32BE";
  buffer[write](0xfeedfacf, 0);
  buffer[write](cpu, 4);
  buffer[write](subtype, 8);
  return buffer;
}

function universal(is64Bit, littleEndian = false) {
  const entrySize = is64Bit ? 32 : 20;
  const slices = [thin(X86_64, 3), thin(ARM64, 0)];
  const buffer = Buffer.alloc(8192 + slices[1].length);
  const write = littleEndian ? "writeUInt32LE" : "writeUInt32BE";
  const write64 = littleEndian ? "writeBigUInt64LE" : "writeBigUInt64BE";
  buffer[write](is64Bit ? 0xcafebabf : 0xcafebabe, 0);
  buffer[write](slices.length, 4);
  for (const [index, slice] of slices.entries()) {
    const entry = 8 + index * entrySize;
    const offset = (index + 1) * 4096;
    buffer[write](slice.readUInt32LE(4), entry);
    buffer[write](slice.readUInt32LE(8), entry + 4);
    if (is64Bit) {
      buffer[write64](BigInt(offset), entry + 8);
      buffer[write64](BigInt(slice.length), entry + 16);
    } else {
      buffer[write](offset, entry + 8);
      buffer[write](slice.length, entry + 12);
    }
    slice.copy(buffer, offset);
  }
  return buffer;
}

async function verifier(t) {
  const root = await mkdtemp(join(tmpdir(), "cua Mach-O "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const executable = join(root, "LCode Computer Use");
  return async (buffer) => {
    await writeFile(executable, buffer);
    return defaultCuaHelperVerifierDependencies.readExecutableArchs(executable);
  };
}

test("the default verifier reads thin Mach-O architecture without macOS developer tools", async (t) => {
  const read = await verifier(t);
  assert.deepEqual(await read(thin(X86_64, 3)), ["x86_64"]);
  assert.deepEqual(await read(thin(ARM64, 0, false)), ["arm64"]);
  assert.deepEqual(await read(thin(X86_64, 8)), ["x86_64h"]);
  assert.deepEqual(await read(thin(ARM64, 0x80000002)), ["arm64e"]);
});

test("the default verifier checks both slices of FAT32 and FAT64 executables", async (t) => {
  const read = await verifier(t);
  assert.deepEqual(await read(universal(false)), ["x86_64", "arm64"]);
  assert.deepEqual(await read(universal(true, true)), ["x86_64", "arm64"]);
});

test("invalid or truncated Mach-O headers fail architecture verification", async (t) => {
  const read = await verifier(t);
  const outOfBounds = universal(true);
  outOfBounds.writeBigUInt64BE(1n << 63n, 16);
  const wrongSlice = universal(false);
  thin(X86_64, 3).copy(wrongSlice, 8192);
  const incompleteSlice = universal(false);
  incompleteSlice.writeUInt32BE(12, 20);
  const mismatchedSubtype = universal(false);
  mismatchedSubtype.writeUInt32BE(8, 12);
  for (const invalid of [
    Buffer.from("not Mach-O"),
    thin(X86_64, 3).subarray(0, 20),
    universal(false).subarray(0, 16),
    outOfBounds,
    wrongSlice,
    incompleteSlice,
    mismatchedSubtype,
  ]) {
    await assert.rejects(read(invalid), /invalid Mach-O header/u);
  }
});
