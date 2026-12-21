import test from "node:test";
import assert from "node:assert/strict";
import { workspaceScan } from "./workspace-scan.js";
import { fitOne } from "./lsp-format.js";
import type { ToolExecutionContext } from "../execution-context.js";
import { resolve } from "node:path";

test("workspace output keeps the longest prefix and drops an unverifiable delta", () => {
  const files = Array.from({ length: 20 }, (_, i) => "src/" + i + ".ts");
  const point = { line: 1, character: 1 };
  const items = Array.from({ length: 100 }, () => ({
    file_path: files[0]!,
    message: "中".repeat(320),
    severity: 1 as const,
    range: { start: point, end: point },
  }));
  const report = {
    operation: "workspaceDiagnostics" as const,
    status: "ok" as const,
    omitted: 0,
    truncated: false,
    workspace: {
      scope: "files" as const,
      files,
      items,
      comparison: { added: 100, resolved: 0, existing: 0 },
    },
  };
  const result = fitOne(report, 5000, 5000, false);
  assert.equal(result.status, "partial");
  assert.equal(result.workspace?.comparison, undefined);
  assert.equal(result.omitted + result.workspace!.items.length, 100);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 5000);
  result.workspace!.items.push(items[0]!);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) > 5000);
  assert.equal(fitOne(report, 200000, 200000, true).workspace?.items.length, 12);
  const tiny = fitOne(report, 260, 260, false);
  assert.ok(tiny.workspace!.files.length < 20 && !tiny.workspace!.items.length);
  assert.ok(Buffer.byteLength(JSON.stringify(tiny)) <= 260);
  assert.equal(report.workspace.items.length, 100);
});

test("bounded diagnostics compare complete scopes only and omit denied files", async () => {
  const workspaceRoot = resolve(".");
  const anchor = {
    workspaceRoot,
    filePath: resolve("a.ts"),
    position: { line: 0, character: 0 },
    operation: "workspaceDiagnostics" as const,
  };
  const input = { operation: anchor.operation, file_path: "a.ts", files: ["a.ts", "b.ts"] };
  const context = {
    workspaceRoot,
    abortSignal: new AbortController().signal,
    allowLspRead: async () => true,
  } as ToolExecutionContext;
  const pos = { line: 1, character: 1 };
  const run = () =>
    workspaceScan(
      context,
      {
        query: async () => ({
          operation: "diagnostics",
          version: 1,
          status: "ok",
          diagnostics: [{ message: "invalid", severity: 1, range: { start: pos, end: pos } }],
          truncated: false,
          omitted: 0,
        }),
      },
      { ...input, baseline: { files: input.files, items: [] } },
      anchor,
    );
  assert.equal((await run()).workspace?.comparison, undefined);
  context.allowLspRead = async (path) => path.endsWith("a.ts");
  const partial = await run();
  assert.equal(partial.status, "partial");
  assert.equal(partial.workspace?.comparison, undefined);
  assert.deepEqual(partial.workspace?.files, ["a.ts"]);
});

test("native diagnostics keep subsequent offsets and upstream omission metadata", async () => {
  const workspaceRoot = resolve(".");
  const anchor = {
    workspaceRoot,
    filePath: resolve("a.ts"),
    position: { line: 0, character: 0 },
    operation: "workspaceDiagnostics" as const,
  };
  const context = {
    workspaceRoot,
    abortSignal: new AbortController().signal,
    allowLspRead: async () => true,
  } as ToolExecutionContext;
  const point = { line: 1, character: 1 };
  for (const omitted of [0, 3]) {
    const items = Array.from({ length: 70 }, (_, i) => ({
      file_path: "a.ts",
      message: "d" + i,
      severity: 1 as const,
      range: { start: point, end: point },
    }));
    const result = await workspaceScan(
      context,
      {
        query: async () => ({
          operation: "workspaceDiagnostics",
          workspace: { scope: "workspace", files: ["a.ts"], items },
          status: omitted ? "partial" : "ok",
          omitted,
          truncated: !!omitted,
          ...(omitted ? { reasons: ["output_limit" as const] } : {}),
        }),
      },
      { operation: anchor.operation, file_path: "a.ts", offset: 50 },
      anchor,
    );
    assert.equal(result.workspace?.items.length, 20);
    assert.equal(result.omitted, omitted);
    assert.equal(result.truncated, !!omitted);
    if (omitted) assert.ok(result.reasons?.includes("output_limit"));
  }
});
