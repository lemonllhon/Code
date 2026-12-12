import assert from "node:assert/strict";
import test from "node:test";
import { lspQuerySchema, lspResultSchema } from "./lsp.js";

const point = { line: 1, character: 1 };
const range = { start: point, end: point };
const base = { status: "ok", omitted: 0, truncated: false };
test("Rust coverage is a fixed partial reason, never a raw analyzer message", () => {
  const result = {
    ...base,
    operation: "impact",
    status: "partial",
    locations: [],
    reasons: ["rust_workspace_incomplete"],
  };
  assert.ok(lspResultSchema.safeParse(result).success);
  assert.ok(!lspResultSchema.safeParse({ ...result, status: "empty" }).success);
  assert.ok(!lspResultSchema.safeParse({ ...result, message: "private" }).success);
  assert.ok(!lspResultSchema.safeParse({ ...result, reasons: ["warning"] }).success);
});

test("diagnostics are bounded, distinct from navigation and versioned", () => {
  const item = { range, severity: 1, message: "type mismatch" };
  const result = { ...base, operation: "diagnostics", version: 2, diagnostics: [item] };
  assert.ok(lspResultSchema.safeParse(result).success);
  for (const invalid of [
    { version: -1 },
    { locations: [] },
    { operation: "hover", hover: null },
    { diagnostics: [] },
    { diagnostics: Array(51).fill(item) },
    { diagnostics: [{ ...item, severity: 9 }] },
    { diagnostics: [{ ...item, message: "x".repeat(1025) }] },
  ])
    assert.ok(!lspResultSchema.safeParse({ ...result, ...invalid }).success);
});

test("hierarchies cross the native boundary without opaque server data or foreign paths", () => {
  for (const operation of ["incomingCalls", "outgoingCalls", "supertypes", "subtypes", "impact"]) {
    const request = { filePath: "a.ts", position: point, operation };
    assert.ok(lspQuerySchema.safeParse(request).success);
    const item = { file_path: "a.ts", range, name: "work" };
    const result = { ...base, operation, locations: [item] };
    assert.ok(lspResultSchema.safeParse(result).success);
    for (const invalid of [{ file_path: "../b.ts" }, { data: {} }, { relation: "unknown" }])
      assert.ok(
        !lspResultSchema.safeParse({ ...result, locations: [{ ...item, ...invalid }] }).success,
      );
  }
});
