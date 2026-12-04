import assert from "node:assert/strict";
import test from "node:test";
import {
  SessionEventType,
  type SessionEvent,
  type SessionId,
  type ToolCallId,
  type ToolUsageRecord,
  type TraceContext,
  type TurnId,
} from "@lcode/contracts";
import type { ToolExecutionResult } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { recordToolUsageFromResult } from "./turn-tool-usage.js";
import { recordToolUsageFromEvent } from "./usage-tool-observability.js";

function createFakeRuntime(records: ToolUsageRecord[]): AgentRuntimeInternal {
  return {
    sessionId: "sess-test" as SessionId,
    registry: new Map(),
    sessionStore: {
      recordModelUsage: async () => undefined,
      upsertTurnUsage: async () => undefined,
      upsertToolUsage: async (record: ToolUsageRecord) => {
        records.push(record);
      },
      pruneUsage: async () => undefined,
    },
  } as unknown as AgentRuntimeInternal;
}

const traceContext: TraceContext = {
  traceId: "trace-1",
  turnId: "turn-1" as TurnId,
};

test("L10: recordToolUsageFromResult preserves command.firstOutputMs instead of overwriting with full duration", async () => {
  const records: ToolUsageRecord[] = [];
  const runtime = createFakeRuntime(records);
  const startedAt = new Date(1_700_000_000_000);
  const completedAt = new Date(1_700_000_060_000);

  const streamingCommand: ToolExecutionResult = {
    toolCallId: "call-stream" as ToolCallId,
    toolName: "Bash",
    success: true,
    output: "ok",
    startedAt,
    completedAt,
    durationMs: 60_000,
    performance: {
      detail: {
        kind: "command",
        command: {
          runMs: 60_000,
          firstOutputMs: 1_450,
          noOutputMs: 1_450,
          exitCode: 0,
          outputBytes: 128,
        },
      },
    },
  };
  await recordToolUsageFromResult(runtime, streamingCommand, traceContext);
  assert.equal(records.length, 1);
  assert.equal(records[0]?.timeToFirstOutputMs, 1_450);
  assert.equal(records[0]?.firstOutputAt, startedAt.getTime() + 1_450);
  assert.equal(records[0]?.durationMs, 60_000);
});

test("L10: recordToolUsageFromResult leaves firstOutputAt undefined for 0-byte silent commands and keeps completion fallback for fast/non-command tools", async () => {
  const records: ToolUsageRecord[] = [];
  const runtime = createFakeRuntime(records);
  const startedAt = new Date(1_700_000_000_000);
  const completedAt = new Date(1_700_000_020_000);

  // Silent command (0 stream bytes, even when serialization wrapper is non-empty)
  await recordToolUsageFromResult(
    runtime,
    {
      toolCallId: "call-silent" as ToolCallId,
      toolName: "Bash",
      success: true,
      output: "Command succeeded with no output",
      startedAt,
      completedAt,
      durationMs: 20_000,
      serialization: {
        returnedBytes: 32,
        originalBytes: 32,
        truncated: false,
        strategy: "inline",
      },
      performance: {
        detail: {
          kind: "command",
          command: {
            runMs: 20_000,
            noOutputMs: 20_000,
            exitCode: 0,
            outputBytes: 0,
          },
        },
      },
    },
    traceContext,
  );
  assert.equal(records[0]?.timeToFirstOutputMs, undefined);
  assert.equal(records[0]?.firstOutputAt, undefined);

  // Fast command exiting before first progress poll but producing real stdout bytes
  await recordToolUsageFromResult(
    runtime,
    {
      toolCallId: "call-fast" as ToolCallId,
      toolName: "Bash",
      success: true,
      output: "M src/index.ts",
      startedAt,
      completedAt: new Date(startedAt.getTime() + 120),
      durationMs: 120,
      performance: {
        detail: {
          kind: "command",
          command: {
            runMs: 120,
            exitCode: 0,
            outputBytes: 14,
          },
        },
      },
    },
    traceContext,
  );
  assert.equal(records[1]?.timeToFirstOutputMs, 120);
  assert.equal(records[1]?.firstOutputAt, startedAt.getTime() + 120);

  // Non-command tool continues using completion timestamp
  await recordToolUsageFromResult(
    runtime,
    {
      toolCallId: "call-read" as ToolCallId,
      toolName: "Read",
      success: true,
      output: "file contents",
      startedAt,
      completedAt: new Date(startedAt.getTime() + 85),
      durationMs: 85,
    },
    traceContext,
  );
  assert.equal(records[2]?.timeToFirstOutputMs, 85);
  assert.equal(records[2]?.firstOutputAt, startedAt.getTime() + 85);
});

test("L10: recordToolUsageFromEvent records timeToFirstOutputMs on ToolCallProgress and ToolCallResult", async () => {
  const records: ToolUsageRecord[] = [];
  const runtime = createFakeRuntime(records);
  const progressEvent: SessionEvent = {
    id: "evt-1" as SessionEvent["id"],
    sessionId: "sess-test" as SessionId,
    turnId: "turn-1" as TurnId,
    traceId: "trace-1",
    sequenceNumber: 1,
    timestamp: new Date(1_700_000_002_100),
    type: SessionEventType.ToolCallProgress,
    payload: {
      toolCallId: "call-prog",
      toolName: "Bash",
      elapsedMs: 2_100,
      outputBytes: 64,
      stdoutBytes: 64,
      stderrBytes: 0,
    },
  } as unknown as SessionEvent;
  await recordToolUsageFromEvent(runtime, progressEvent, traceContext);
  assert.equal(records[0]?.firstOutputAt, 1_700_000_002_100);
  assert.equal(records[0]?.timeToFirstOutputMs, 2_100);

  const resultEvent: SessionEvent = {
    id: "evt-2" as SessionEvent["id"],
    sessionId: "sess-test" as SessionId,
    turnId: "turn-1" as TurnId,
    traceId: "trace-1",
    sequenceNumber: 2,
    timestamp: new Date(1_700_000_030_000),
    type: SessionEventType.ToolCallResult,
    payload: {
      toolCallId: "call-prog",
      toolName: "Bash",
      duration: 30_000,
      result: {
        returnedBytes: 100,
        perf: {
          detail: {
            kind: "command",
            command: {
              exitCode: 0,
              firstOutputMs: 1_900,
            },
          },
        },
      },
    },
  } as unknown as SessionEvent;
  await recordToolUsageFromEvent(runtime, resultEvent, traceContext);
  assert.equal(records[1]?.timeToFirstOutputMs, 1_900);
});
