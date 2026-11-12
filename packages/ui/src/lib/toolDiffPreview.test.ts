import assert from "node:assert/strict";
import test from "node:test";
import { buildUnifiedDiff } from "./toolDiffPreview.js";

// Ordinary text files can exceed V8's argument count limit before exhausting memory.
const LARGE_LINE_COUNT = 180_000;
const largeText = Array.from({ length: LARGE_LINE_COUNT }, (_, index) => `row-${index}`).join("\n");

for (const change of ["create", "delete", "prefix", "suffix"] as const) {
  test(`large ${change} diff retains every line without expanding function arguments`, () => {
    const before = change === "create" ? "" : change === "suffix" ? `old\n${largeText}` : largeText;
    const after =
      change === "delete"
        ? ""
        : change === "prefix"
          ? `${largeText}\nnew`
          : change === "suffix"
            ? `new\n${largeText}`
            : largeText;
    const patch = buildUnifiedDiff(before, after, "large.txt")!;
    const lines = patch.split("\n");
    const prefix = change === "create" ? "+" : change === "delete" ? "-" : " ";
    const retained = lines.slice(4).filter((line) => line.startsWith(prefix));
    assert.equal(retained.length, LARGE_LINE_COUNT);
    assert.equal(retained[0], `${prefix}row-0`);
    assert.equal(retained.at(-1), `${prefix}row-${LARGE_LINE_COUNT - 1}`);
    if (change === "create") assert.equal(lines[1], "--- /dev/null");
    if (change === "delete") assert.equal(lines[2], "+++ /dev/null");
    if (change === "prefix") assert.equal(lines.at(-1), "+new");
    if (change === "suffix") assert.deepEqual(lines.slice(4, 6), ["+new", "-old"]);
  });
}

test("large shared context still produces the requested compact diff", () => {
  const patch = buildUnifiedDiff(largeText, `${largeText}\nnew`, "large.txt", { contextLines: 3 })!;
  assert.ok(patch.includes("+new"));
  assert.ok(patch.includes(` row-${LARGE_LINE_COUNT - 1}`));
  assert.ok(!patch.includes(" row-0\n"));
  assert.ok(patch.split("\n").length < 15);
});
