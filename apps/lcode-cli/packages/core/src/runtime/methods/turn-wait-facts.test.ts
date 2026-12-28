import assert from "node:assert/strict";
import test from "node:test";
import type { ToolExecutionResult } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { appendProjectMemoryRecallForTurn } from "./turn-project-memory-recall.js";
import { collectTurnWaitFacts, recordTurnWaitBatch } from "./turn-wait-facts.js";

test("waiting counts adopted memory once and never reports muted candidates or their text", async () => {
  const candidateResults = [{ filename: "ignored.md" }, { filename: "private.md" }];
  const passages = [
    { filename: "private.md", content: "first passage" },
    { filename: "private.md", content: "second passage" },
  ];
  for (const { results, matches } of [
    { results: [], matches: 0 },
    { results: passages, matches: 1 },
    { results: [...passages, { filename: "replacement.md", content: "replacement" }], matches: 2 },
  ]) {
    let calls = 0;
    const runtime = {
      config: {},
      memoryRoot: "/memory",
      fileSystemPort: {},
      projectMemoryRecallIndex: {
        async recall() {
          calls++;
          return {
            attachment: matches ? "private memory" : undefined,
            candidateResults,
            results,
          };
        },
      },
    } as unknown as AgentRuntimeInternal;
    const state = {
      modelStepCount: 0,
      turnRecallQuery: "fixture query",
      turnRequestState: { entries: [], outputTokenContinuationCount: 0 },
      turnAbortSignal: new AbortController().signal,
    } as unknown as RegularTurnLoopState;
    await appendProjectMemoryRecallForTurn(runtime, state);
    await appendProjectMemoryRecallForTurn(runtime, state);
    assert.equal(calls, 1);
    const items = state.memoryRecallItems;
    assert.ok(items);
    assert.equal(items.length, matches === 2 ? 3 : 2);
    assert.deepEqual(Object.fromEntries(items.map((item) => [item.filename, item.injected])), {
      "ignored.md": false,
      "private.md": matches > 0,
      ...(matches === 2 ? { "replacement.md": true } : {}),
    });
    assert.equal(state.turnRequestState.entries.length, matches ? 1 : 0);
    assert.deepEqual(collectTurnWaitFacts(state), matches ? { memoryMatches: matches } : {});
  }
});

const compared = (count: number) => ({
  status: "compared",
  added: { count, items: [] },
  existing: { count: 4, items: [] },
  resolved: { count: 5, items: [] },
});

function result(toolName: string, toolCallId: string, output: unknown, success = true) {
  return { success, toolName, toolCallId, output } as ToolExecutionResult;
}

test("last complete tool batch counts only distinct, valid before/after edit comparisons", () => {
  const state = {} as RegularTurnLoopState;
  const edit = result("Edit", "one", { diagnostics: compared(2) });
  const patch = result("ApplyPatch", "many", {
    files: [
      { filePath: "/a", diagnostics: compared(6) },
      { filePath: "/b", diagnostics: compared(0) },
      { filePath: "/c", diagnostics: { status: "unavailable" } },
    ],
  });
  recordTurnWaitBatch(state, [edit, edit, patch], "main");
  assert.deepEqual(collectTurnWaitFacts(state), { comparedEdits: 3, newDiagnostics: 8 });
  recordTurnWaitBatch(state, [result("Write", "clean", { diagnostics: compared(0) })], "main");
  assert.deepEqual(collectTurnWaitFacts(state), { comparedEdits: 1, newDiagnostics: 0 });
  recordTurnWaitBatch(
    state,
    [
      result("LSP", "raw", { diagnostics: compared(1) }),
      result("Edit", "failed", { diagnostics: compared(1) }, false),
      result("Write", "bad", { diagnostics: compared(-1) }),
      result("Edit", "missing", { diagnostics: { status: "unavailable" } }),
    ],
    "main",
  );
  assert.deepEqual(collectTurnWaitFacts(state), {});
});

test("an oversized patch cannot report partial comparison results from this or the previous batch", () => {
  const state = { historyRecallMatchCount: 1 } as RegularTurnLoopState;
  const edit = result("Edit", "edit", { diagnostics: compared(0) });
  recordTurnWaitBatch(state, [edit], "main");
  assert.deepEqual(collectTurnWaitFacts(state), {
    historyMatches: 1,
    comparedEdits: 1,
    newDiagnostics: 0,
  });
  const patch = result("ApplyPatch", "many", {
    files: Array.from({ length: 130 }, (_, i) => ({ filePath: "/" + i, diagnostics: compared(2) })),
  });
  recordTurnWaitBatch(state, [edit, patch], "main");
  assert.deepEqual(collectTurnWaitFacts(state), { historyMatches: 1 });
});

test("only recent full Read results within the active workspace are outline candidates", () => {
  const state = {} as RegularTurnLoopState;
  const read = (path: string, metadata: Record<string, unknown> = {}) =>
    ({
      ...result("Read", path, { type: "text", filePath: path }),
      readFileStateMetadata: {
        tool: "Read",
        workspaceKey: "main",
        path,
        offset: 1,
        isPartialView: false,
        ...metadata,
      },
    }) as ToolExecutionResult;
  recordTurnWaitBatch(
    state,
    Array.from({ length: 10 }, (_, i) => read("/" + i)),
    "main",
  );
  recordTurnWaitBatch(
    state,
    [
      read("/5"),
      read("/unrelated", { workspaceKey: "other" }),
      read("/range", { limit: 1 }),
      read("/slice", { offset: 12 }),
      read("/partial", { isPartialView: true }),
      read("/wrong-shape", { path: undefined }),
      read("/replay", { needsContentReplay: true }),
      read("relative"),
      { ...read("/failed"), success: false },
    ],
    "main",
  );
  assert.deepEqual(state.waitReadPaths, ["/5", "/9", "/8", "/7", "/6", "/4", "/3", "/2"]);
  assert.deepEqual(collectTurnWaitFacts(state), {});
});
