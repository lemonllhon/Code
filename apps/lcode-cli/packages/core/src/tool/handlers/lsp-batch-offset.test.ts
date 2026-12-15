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
  assert.match(rendered1.guidance, /#1 goToDefinition.*offset=13/);
  assert.match(rendered1.guidance, /#2 goToTypeDefinition.*server_error/);
  assert.doesNotMatch(rendered1.guidance, /unsupported/);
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
  assert.match(rendered2.guidance, /#1 goToTypeDefinition.*server_error/);
  assert.ok(!rendered2.reasons?.includes("unsupported"));
  assert.match(rendered2.guidance, /partial/);
  assert.equal(rendered2.additionalResults[0].operation, "goToDefinition");
  assert.equal(rendered2.additionalResults[0].locations.length, 1);
});

test("Vue alternatives and later empty pages remain distinct across duplicate operations", async () => {
  const point = { line: 1, character: 1 };
  const context = {
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    abortSignal: new AbortController().signal,
    lspPort: {
      async query({ offset }: { offset?: number }) {
        return {
          operation: "goToDefinition",
          sourceHash: "a".repeat(64),
          status: offset ? "empty" : "ok",
          locations: offset
            ? []
            : ["a.vue", "b.vue"].map((file_path) => ({
                file_path,
                range: { start: point, end: point },
              })),
          omitted: 0,
          truncated: false,
        };
      },
    },
  } as unknown as ToolExecutionContext;
  const lookup = { operation: "goToDefinition", ...point };
  const output = await lspToolEntry.handler(
    {
      ...lookup,
      file_path: "Card.vue",
      additional_queries: [{ ...lookup, offset: 2 }],
    },
    context,
  );
  const { guidance } = JSON.parse(String(lspToolEntry.formatModelContent!(output)));
  assert.match(guidance, /candidates.*branches/);
  assert.match(guidance, /#2 goToDefinition.*page/);
  assert.doesNotMatch(guidance, /no hits here/);
});

test("clipped TS results advance by visible rows and distinguish scan limits from pagination", async () => {
  const point = { line: 1, character: 1 };
  const context = {
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    abortSignal: new AbortController().signal,
    lspPort: {
      async query() {
        return {
          operation: "findReferences",
          status: "partial",
          reasons: ["workspace_incomplete", "request_limit"],
          locations: Array.from({ length: 30 }, (_, i) => ({
            file_path: i + ".ts",
            range: { start: point, end: point },
          })),
          omitted: 0,
          truncated: true,
        };
      },
    },
  } as unknown as ToolExecutionContext;
  const ask = async (offset: number) => {
    const result = await lspToolEntry.handler(
      {
        operation: "findReferences",
        ...point,
        offset,
        compact: true,
        file_path: "api.ts",
      },
      context,
    );
    return JSON.parse(String(lspToolEntry.formatModelContent!(result)));
  };
  const result = await ask(25);
  assert.equal(result.locations.length, 12);
  assert.match(result.guidance, /next offset=37/);
  assert.match(result.guidance, /unscanned/);
  assert.match(result.guidance, /tsconfig/);
  assert.doesNotMatch(result.guidance, /Maven|NuGet/);
  assert.doesNotMatch((await ask(10000)).guidance, /next offset|Pass offset/);
});
