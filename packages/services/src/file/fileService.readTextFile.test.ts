import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFileService } from "./fileService.js";
import { trimIncompleteTrailingUtf8 } from "./textSliceUtf8.js";

test("trimIncompleteTrailingUtf8 trims incomplete 2/3/4-byte UTF-8 tails without altering complete sequences", () => {
  const ascii = Buffer.from("hello", "utf-8");
  assert.deepEqual(trimIncompleteTrailingUtf8(ascii), ascii);

  const twoByte = Buffer.from("aé", "utf-8"); // a + 0xc3 0xa9
  assert.deepEqual(trimIncompleteTrailingUtf8(twoByte), twoByte);
  assert.equal(trimIncompleteTrailingUtf8(twoByte.subarray(0, 2)).toString("utf-8"), "a");

  const threeByte = Buffer.from("a中", "utf-8"); // a + 0xe4 0xb8 0xad
  assert.deepEqual(trimIncompleteTrailingUtf8(threeByte), threeByte);
  assert.equal(trimIncompleteTrailingUtf8(threeByte.subarray(0, 2)).toString("utf-8"), "a");
  assert.equal(trimIncompleteTrailingUtf8(threeByte.subarray(0, 3)).toString("utf-8"), "a");

  const fourByte = Buffer.from("a😀", "utf-8"); // a + 0xf0 0x9f 0x98 0x80
  assert.deepEqual(trimIncompleteTrailingUtf8(fourByte), fourByte);
  assert.equal(trimIncompleteTrailingUtf8(fourByte.subarray(0, 2)).toString("utf-8"), "a");
  assert.equal(trimIncompleteTrailingUtf8(fourByte.subarray(0, 3)).toString("utf-8"), "a");
  assert.equal(trimIncompleteTrailingUtf8(fourByte.subarray(0, 4)).toString("utf-8"), "a");
});

test("readTextFile reads files up to 2 MB completely and safely truncates larger UTF-8 files", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-file-service-read-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const service = createFileService();

  // 1. 512 KB 文件（超过旧 256 KB 上限，但在新 2 MB 上限内）应完整读取
  const mediumPath = join(dir, "medium.md");
  const mediumContent = "# Spec\n" + "a".repeat(512 * 1024);
  await writeFile(mediumPath, mediumContent, "utf-8");
  const mediumSlice = await service.readTextFile({
    path: mediumPath,
    offset: 0,
    length: 2 * 1024 * 1024,
  });
  assert.equal(mediumSlice.truncated, false);
  assert.equal(mediumSlice.isBinary, false);
  assert.equal(mediumSlice.content, mediumContent);
  assert.equal(mediumSlice.bytesRead, Buffer.byteLength(mediumContent, "utf-8"));
  assert.equal(mediumSlice.totalBytes, mediumSlice.bytesRead);

  // 2. 超过 2 MB 且在 2 MB 边界切在中文字符中间时，应回退到完整 UTF-8 字符边界
  const largePath = join(dir, "large-utf8.md");
  const maxBytes = 2 * 1024 * 1024;
  // maxBytes - 1 个 ASCII 字节 + "中文测试"：2 MB 截断点正好落在 "中" 的第 1 字节后
  const prefix = "x".repeat(maxBytes - 1);
  const largeContent = `${prefix}中文测试`;
  await writeFile(largePath, largeContent, "utf-8");
  const largeSlice = await service.readTextFile({
    path: largePath,
    offset: 0,
    length: maxBytes + 1024,
  });
  assert.equal(largeSlice.truncated, true);
  assert.equal(largeSlice.isBinary, false);
  assert.equal(largeSlice.content.includes("\uFFFD"), false);
  assert.equal(largeSlice.bytesRead, maxBytes - 1);
  assert.equal(largeSlice.content.length, maxBytes - 1);
  assert.equal(largeSlice.totalBytes, Buffer.byteLength(largeContent, "utf-8"));

  // 3. 二进制文件超限时仍标记为 isBinary
  const binaryPath = join(dir, "large.bin");
  const binaryBuffer = Buffer.alloc(maxBytes + 64, 0);
  await writeFile(binaryPath, binaryBuffer);
  const binarySlice = await service.readTextFile({ path: binaryPath, offset: 0, length: maxBytes });
  assert.equal(binarySlice.isBinary, true);
  assert.equal(binarySlice.content, "");
  assert.equal(binarySlice.totalBytes, binaryBuffer.length);
});
