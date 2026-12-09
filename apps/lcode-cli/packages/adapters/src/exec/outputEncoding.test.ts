import assert from "node:assert/strict";
import test from "node:test";
import iconv from "iconv-lite";
import {
  createExecutionOutputStreamDecoder,
  decodeExecutionOutputBuffer,
} from "./outputEncoding.js";

test("decodeExecutionOutputBuffer preserves mixed UTF-8 and GB18030 lines in the same stream", () => {
  const utf8Header = Buffer.from("=== 复制 cfworker 输入到 worktree ===\n", "utf8");
  const gbkError = iconv.encode("文件名、目录名或卷标语法不正确。\r\n", "gb18030");
  const utf8Footer = Buffer.from("=== 验证 ===\npkg ok\n", "utf8");
  const mixed = Buffer.concat([utf8Header, gbkError, utf8Footer]);

  assert.equal(
    decodeExecutionOutputBuffer(mixed, "gb18030"),
    "=== 复制 cfworker 输入到 worktree ===\n文件名、目录名或卷标语法不正确。\r\n=== 验证 ===\npkg ok\n",
  );
});

test("createExecutionOutputStreamDecoder decodes mixed UTF-8 and GB18030 chunks without locking mode", () => {
  const decoder = createExecutionOutputStreamDecoder("gb18030");

  // 1. UTF-8 chunk followed by GBK chunk followed by UTF-8 chunk
  const c1 = decoder.write(Buffer.from("=== 复制输入 ===\n", "utf8"));
  const c2 = decoder.write(iconv.encode("文件名、目录名或卷标语法不正确。\r\n", "gb18030"));
  const c3 = decoder.write(Buffer.from("=== 验证完成 ===\n", "utf8"));
  assert.equal(
    c1 + c2 + c3,
    "=== 复制输入 ===\n文件名、目录名或卷标语法不正确。\r\n=== 验证完成 ===\n",
  );

  // 2. Split 3-byte UTF-8 character across chunk boundary without trailing newline
  const splitChar = Buffer.from("进度正常", "utf8");
  const partA = decoder.write(splitChar.subarray(0, 5));
  const partB = decoder.write(splitChar.subarray(5));
  assert.equal(partA + partB, "进度正常");
});
