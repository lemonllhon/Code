import assert from "node:assert/strict";
import test from "node:test";
import { readRawToolCallFileSummaries } from "./fileSummaries.js";

test("large structured edit hunks retain every line without overflowing the call stack", () => {
  const count = 180_000;
  const lines = Array.from({ length: count }, (_, index) => `+row-${index}`);
  const summaries = readRawToolCallFileSummaries({
    display: {
      kind: "file_diff",
      filePath: "/workspace/large.txt",
      additions: count,
      deletions: 0,
      structuredPatch: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: count, lines }],
    },
  });
  assert.equal(summaries.length, 1);
  assert.deepEqual(summaries[0]!.changeStat, { added: count, removed: 0 });
  assert.equal(
    summaries[0]!.patch,
    ["--- a/large.txt", "+++ b/large.txt", `@@ -0,0 +1,${count} @@`, ...lines].join("\n"),
  );
  assert.equal(lines.length, count, "reading the preview cannot consume source hunks");
});
