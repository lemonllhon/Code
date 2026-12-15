import assert from "node:assert/strict";
import test from "node:test";
import type { ToolExecutionContext } from "../types.js";
import { lspToolEntry } from "./lsp.js";

test("LSP tool isolates server_error in additional_queries and preserves sibling results even if primary degrades", async () => {
  const seenOffsets: number[] = [];
  const batchContext = {
    toolCallId: "t-batch",
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    abortSignal: new AbortController().signal,
    lspPort: {
      async query() {
        throw new Error("expected queryBatch");
      },
      async queryBatch(request: { items: ReadonlyArray<{ operation: string; offset?: number }> }) {
        return request.items.map((item) => {
          seenOffsets.push(item.offset ?? 0);
          if (item.operation === "goToTypeDefinition") {
            return { ok: false as const, code: "server_error" };
          }
          return {
            ok: true as const,
            result: {
              operation: item.operation,
              status: "partial" as const,
              sourceHash: "c".repeat(64),
              locations: [
                {
                  file_path: "src/Demo.java",
                  range: { start: { line: 10, character: 5 }, end: { line: 10, character: 15 } },
                },
              ],
              truncated: true,
              omitted: 8,
              reasons: ["location_limit" as const],
            },
          };
        });
      },
    },
  } as unknown as ToolExecutionContext;

  // 1. Healthy primary + failing goToTypeDefinition in additional_queries
  const subFail = await lspToolEntry.handler(
    {
      operation: "goToDefinition",
      file_path: "package.json",
      line: 1,
      character: 1,
      offset: 12,
      additional_queries: [{ operation: "goToTypeDefinition", line: 1, character: 1 }],
    },
    batchContext,
  );
  const rendered1 = JSON.parse(String(lspToolEntry.formatModelContent!(subFail)));
  assert.equal(rendered1.locations.length, 1);
  assert.deepEqual(rendered1.additionalResults, [
    { operation: "goToTypeDefinition", error: "server_error" },
  ]);
  assert.match(rendered1.guidance, /Pass offset \(0-based\) to paginate/);
  assert.deepEqual(seenOffsets, [12, 0]);

  // 2. Failing primary (server_error) + healthy sibling in additional_queries degrades primary instead of discarding batch
  const primaryFail = await lspToolEntry.handler(
    {
      operation: "goToTypeDefinition",
      file_path: "package.json",
      line: 1,
      character: 1,
      additional_queries: [{ operation: "goToDefinition", line: 1, character: 1 }],
    },
    batchContext,
  );
  const rendered2 = JSON.parse(String(lspToolEntry.formatModelContent!(primaryFail)));
  assert.equal(rendered2.operation, "goToTypeDefinition");
  assert.equal(rendered2.status, "partial");
  assert.ok(!rendered2.reasons?.includes("unsupported"));
  assert.match(rendered2.guidance, /partial/);
  assert.equal(rendered2.additionalResults[0].operation, "goToDefinition");
  assert.equal(rendered2.additionalResults[0].locations.length, 1);
});
