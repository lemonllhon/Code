import assert from "node:assert/strict";
import test from "node:test";
import { formatFileDiffDisplay } from "./app-tool-diff-display.js";

test("atomic same-file Edit displays both separated hunks in the TUI", () => {
  const display = formatFileDiffDisplay({
    kind: "file_diff",
    filePath: "/fixture/labels.ts",
    additions: 2,
    deletions: 2,
    structuredPatch: [
      { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-first", "+FIRST"] },
      { oldStart: 10, oldLines: 1, newStart: 10, newLines: 1, lines: ["-last", "+LAST"] },
    ],
  });
  assert.match(display.diff ?? "", /\+FIRST/u);
  assert.match(display.diff ?? "", /\+LAST/u);
  assert.equal(display.structuredPatch?.length, 2);
});
