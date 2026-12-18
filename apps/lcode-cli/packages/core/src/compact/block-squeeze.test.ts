import assert from "node:assert/strict";
import test from "node:test";
import { squeezeLargeTablesAndRepetitiveBlocks } from "./block-squeeze.js";
import { toolResultPreview } from "./tool-result-folding.js";

test("X09 squeezeLargeTablesAndRepetitiveBlocks folds large Markdown tables preserving header and tail rows", () => {
  const rows = [
    "| id | status | latency |",
    "| --- | --- | --- |",
    ...Array.from({ length: 40 }, (_, i) => `| row-${i + 1} | ok | ${10 + i}ms |`),
  ];
  const input = rows.join("\n");
  const squeezed = squeezeLargeTablesAndRepetitiveBlocks(input);

  assert.ok(squeezed.length < input.length);
  assert.ok(squeezed.includes("| id | status | latency |"));
  assert.ok(squeezed.includes("| row-1 | ok | 10ms |"));
  assert.ok(squeezed.includes("| row-5 | ok | 14ms |"));
  assert.ok(squeezed.includes("[… 33 table rows omitted …]"));
  assert.ok(squeezed.includes("| row-40 | ok | 49ms |"));
});

test("X09 squeezeLargeTablesAndRepetitiveBlocks collapses timestamp-varying repetitive log runs while keeping trailing error", () => {
  const logs = [
    ...Array.from(
      { length: 30 },
      (_, i) => `2026-12-18T10:00:${String(i).padStart(2, "0")}Z WARN retry worker pool busy (${120 + i}ms)`,
    ),
    "FATAL: database migration checksum mismatch on v42",
  ].join("\n");

  const squeezed = squeezeLargeTablesAndRepetitiveBlocks(logs);
  assert.ok(squeezed.includes("[… repeated 29 more times …]"));
  assert.ok(squeezed.includes("FATAL: database migration checksum mismatch on v42"));

  // toolResultPreview 在 microcompact 边界集成该压缩，避免真实错误被截断丢失
  const preview = toolResultPreview(logs, "Bash");
  assert.ok(preview.includes("[… repeated 29 more times …]"));
  assert.ok(preview.includes("FATAL: database migration checksum mismatch on v42"));
});
