import assert from "node:assert/strict";
import test from "node:test";
import { extractSanitizedMcpErrorSummary } from "./adapter-calls.js";

test("MCP warning summaries only expose known categories and never echo tool text", () => {
  assert.equal(extractSanitizedMcpErrorSummary(undefined), undefined);
  assert.equal(extractSanitizedMcpErrorSummary([{ type: "image", data: "abc" }]), undefined);
  assert.equal(
    extractSanitizedMcpErrorSummary([
      { type: "text", text: "ReferenceError:\tfoo is not defined\n\u0007  at line 3" },
      { type: "text", text: "second detail" },
    ]),
    "ReferenceError",
  );

  assert.equal(extractSanitizedMcpErrorSummary([{ type: "text", text: "\n\t" }]), undefined);
  for (const text of ["Authorization: Bearer fixture", "private user text", "E".repeat(500)]) {
    assert.equal(extractSanitizedMcpErrorSummary([{ type: "text", text }]), "ToolError");
  }
  assert.equal(
    extractSanitizedMcpErrorSummary([{ type: "text", text: "TypeError: password=fixture" }]),
    "TypeError",
  );
});
