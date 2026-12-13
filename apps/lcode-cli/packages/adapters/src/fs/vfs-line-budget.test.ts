import assert from "node:assert/strict";
import test from "node:test";
import { trySearchTextViaNativeVfs } from "./vfs-native-search.js";

test("trySearchTextViaNativeVfs preserves Rust pre-truncated lines without double-truncating and falls back for old daemons", async () => {
  const preTruncatedText = `…${"a".repeat(120)}TARGET_TOKEN${"b".repeat(368)}… [line truncated, 2500000 chars]`;

  const resultNewDaemon = await trySearchTextViaNativeVfs(
    {
      vfsGrep: async () => ({
        candidateLimited: false,
        durationMs: 2,
        entries: [
          {
            lineNumber: 1,
            lineTruncated: true,
            matched: true,
            path: "dist/bundle.min.js",
            submatches: [{ end: 133, start: 121, text: "" }],
            text: preTruncatedText,
          } as never,
        ],
        files: ["dist/bundle.min.js"],
        numMatches: 1,
        partialIo: false,
      }),
    },
    {
      outputMode: "content",
      path: process.cwd(),
      pattern: "TARGET_TOKEN",
    },
  );

  assert.ok(resultNewDaemon);
  // 若未识别 lineTruncated=true，boundRipgrepLineText 会看到长度 > 500（因拼接了省略尾注）并二次追加 "[line truncated...]"！
  assert.equal(resultNewDaemon.entries[0]?.text, preTruncatedText);

  // 旧远端 daemon 未发送 lineTruncated 时，TS 层继续围绕原始字节偏移 40_000 安全裁剪
  const rawHugeLine = `${"x".repeat(40_000)}LEGACY_MATCH${"y".repeat(40_000)}`;
  const resultLegacyDaemon = await trySearchTextViaNativeVfs(
    {
      vfsGrep: async () => ({
        candidateLimited: false,
        durationMs: 3,
        entries: [
          {
            lineNumber: 1,
            matched: true,
            path: "dist/legacy.min.js",
            submatches: [{ end: 40_012, start: 40_000, text: "" }],
            text: rawHugeLine,
          },
        ],
        files: ["dist/legacy.min.js"],
        numMatches: 1,
        partialIo: false,
      }),
    },
    {
      outputMode: "content",
      path: process.cwd(),
      pattern: "LEGACY_MATCH",
    },
  );

  assert.ok(resultLegacyDaemon);
  const legacyText = resultLegacyDaemon.entries[0]?.text ?? "";
  assert.ok(legacyText.includes("LEGACY_MATCH"));
  assert.ok(legacyText.length < 1_000);
  assert.match(legacyText, /\[line truncated, 80012 chars\]$/);
});
