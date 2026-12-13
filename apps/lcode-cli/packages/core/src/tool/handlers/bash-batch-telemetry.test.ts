import assert from "node:assert/strict";
import test from "node:test";
import type { ExecutionBatchResult, ExecutionResult } from "@lcode/contracts";
import { executeBashBatchHandler } from "./bash-batch-execution.js";
import { readToolExecutionTelemetry, toolExecutionLogFields } from "./tool-perf.js";
import type { ToolExecutionContext } from "../types.js";

function makeExecResult(
  engine: ExecutionResult["engine"],
  exitCode = 0,
  stdout = "ok\n",
): ExecutionResult {
  const now = new Date();
  return {
    status: exitCode === 0 ? "completed" : "failed",
    exitCode,
    stdout: { text: stdout, bytes: Buffer.byteLength(stdout), truncated: false },
    stderr: { text: "", bytes: 0, truncated: false },
    durationMs: 12,
    timedOut: false,
    cancelled: false,
    startedAt: now,
    completedAt: now,
    engine,
  };
}

test("BashBatch attaches mixed engine breakdown telemetry for execd-native and node paths", async () => {
  const timeoutPolicy = { defaultTimeoutMs: 120_000, maxTimeoutMs: 600_000 };
  const nativeContext = {
    toolCallId: "batch_native",
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    abortSignal: new AbortController().signal,
    executionPort: {
      async run() {
        throw new Error("should use runBatch");
      },
      async runBatch(): Promise<ExecutionBatchResult> {
        return {
          durationMs: 25,
          results: [
            {
              id: "a",
              command: "wc -l a.ts",
              skipped: false,
              result: makeExecResult("execd-builtin", 0),
            },
            {
              id: "b",
              command: "node -v",
              skipped: false,
              result: makeExecResult("execd-external", 1),
            },
            { id: "c", command: "echo skip", skipped: true },
          ],
        };
      },
    },
  } as unknown as ToolExecutionContext;

  const nativeOut = await executeBashBatchHandler(
    {
      jobs: [
        { id: "a", cmd: "wc -l a.ts" },
        { id: "b", cmd: "node -v" },
        { id: "c", cmd: "echo skip", after: ["b"] },
      ],
    },
    nativeContext,
    timeoutPolicy,
  );
  const nativePerf = readToolExecutionTelemetry(nativeOut);
  assert.equal(nativePerf?.backend, "execd-native");
  assert.equal(nativePerf?.detail?.kind, "batch");
  if (nativePerf?.detail?.kind === "batch") {
    assert.deepEqual(nativePerf.detail.batch, {
      jobCount: 3,
      builtinCount: 1,
      externalCount: 1,
      nodeCount: 0,
      skippedCount: 1,
      failedCount: 1,
    });
  }
  assert.deepEqual(toolExecutionLogFields(nativePerf), {
    executionEngine: "execd-mixed",
    toolBackend: "execd-native",
    batchJobCount: 3,
    batchBuiltinCount: 1,
    batchExternalCount: 1,
    batchNodeCount: 0,
    batchSkippedCount: 1,
    batchFailedCount: 1,
  });

  // Node fallback path (no runBatch)
  const nodeContext = {
    toolCallId: "batch_node",
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    abortSignal: new AbortController().signal,
    executionPort: {
      async run() {
        return makeExecResult("node", 0);
      },
    },
  } as unknown as ToolExecutionContext;

  const nodeOut = await executeBashBatchHandler(
    { cmds: ["echo one", "echo two"] },
    nodeContext,
    timeoutPolicy,
  );
  const nodePerf = readToolExecutionTelemetry(nodeOut);
  assert.deepEqual(toolExecutionLogFields(nodePerf), {
    executionEngine: "node",
    toolBackend: "node",
    batchJobCount: 2,
    batchBuiltinCount: 0,
    batchExternalCount: 0,
    batchNodeCount: 2,
    batchSkippedCount: 0,
    batchFailedCount: 0,
  });
});
