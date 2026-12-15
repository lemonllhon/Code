import test from "node:test";
import assert from "node:assert/strict";
import { workspaceScan } from "./workspace-scan.js";
import type { ToolExecutionContext } from "../execution-context.js";
import { resolve } from "node:path";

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
