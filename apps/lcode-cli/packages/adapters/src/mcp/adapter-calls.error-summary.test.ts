import assert from "node:assert/strict";
import test from "node:test";
import { extractSanitizedMcpErrorSummary } from "./adapter-calls.js";

test("extractSanitizedMcpErrorSummary collapses whitespace/control chars and truncates to 240 chars", () => {
  assert.equal(extractSanitizedMcpErrorSummary(undefined), undefined);
  assert.equal(extractSanitizedMcpErrorSummary([{ type: "image", data: "abc" }]), undefined);
  assert.equal(
    extractSanitizedMcpErrorSummary([
      { type: "text", text: "ReferenceError:\tfoo is not defined\n\u0007  at line 3" },
      { type: "text", text: "second detail" },
    ]),
    "ReferenceError: foo is not defined at line 3 | second detail",
  );

  const huge = "E".repeat(500);
  const truncated = extractSanitizedMcpErrorSummary([{ type: "text", text: huge }]);
  assert.ok(truncated);
  assert.equal(truncated.length, 240);
  assert.ok(truncated.endsWith("…"));
});
