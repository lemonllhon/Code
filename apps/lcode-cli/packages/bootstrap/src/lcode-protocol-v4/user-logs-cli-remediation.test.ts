import assert from "node:assert/strict";
import test from "node:test";
import {
  SessionEventType,
  WebSearchOutputSchema,
  createTraceId,
  type SessionEvent,
} from "@lcode/contracts";
import { browserFixture } from "../lcode-protocol/browser-control-broker.fixture.js";
import { protocolMcpServersToRuntimeMcpConfig } from "../lcode-protocol/protocol-mcp-config.js";
import { mergeColdConversationEvents } from "./cold-event-merge.js";
import { applyRequestedSessionConfig } from "./commands/handlers/model-config.js";
import type { V4CommandCoreHost, V4SessionRecordView } from "./commands/types.js";

function makeSessionEvent(index: number, type: string, turnId = "turn-1"): SessionEvent {
  return {
    id: `ev-${index}` as SessionEvent["id"],
    sessionId: "sess-1" as SessionEvent["sessionId"],
    turnId: turnId as SessionEvent["turnId"],
    type: type as SessionEvent["type"],
    timestamp: new Date(index),
    sequenceNumber: index,
    traceId: "trace-1" as SessionEvent["traceId"],
    payload: {},
  };
}

test("V4 cold merge classifies every standard SessionEventType without unclassified warnings", () => {
  const allStandardEvents = Object.values(SessionEventType).map((type, idx) =>
    makeSessionEvent(idx + 1, type, "runtime-turn-1"),
  );
  const completedTurnTranscript = [
    {
      info: {
        id: "user-1",
        role: "user",
        time: { created: 1 },
        anchor: { turnId: "runtime-turn-1", sourceCommandId: "cmd-1" },
      },
      parts: [{ type: "text", id: "p-1", text: "hi" }],
    },
    {
      info: {
        id: "assistant-1",
        role: "assistant",
        parentID: "user-1",
        time: { created: 2, completed: 3 },
        anchor: { turnId: "runtime-turn-1" },
      },
      parts: [{ type: "text", id: "p-2", text: "done" }],
    },
  ] as unknown as Parameters<typeof mergeColdConversationEvents>[0]["messages"];
  const merged = mergeColdConversationEvents({
    sessionId: "sess-1",
    messages: completedTurnTranscript,
    memoryEvents: allStandardEvents,
  });
  const unclassified = merged.diagnostics.find(
    (d) => d.code === "cold_merge.unclassified_event_preserved",
  );
  assert.equal(unclassified, undefined);
  const suppressedInternal = merged.diagnostics.find(
    (d) => d.code === "cold_merge.non_product_event_suppressed",
  );
  assert.ok(suppressedInternal && suppressedInternal.count > 0);
  assert.equal(
    merged.events.some((ev) => ev.type === SessionEventType.ToolBatchComplete),
    false,
  );
});

test("applyRequestedSessionConfig strips unsupported speed on createSession while preserving target model and mode", async () => {
  let activeSelection: {
    providerId: string;
    modelId: string;
    options?: Record<string, unknown>;
  } = { providerId: "default-p", modelId: "default-m" };
  let appliedExecutionState: unknown;
  let appliedFollowupMode: unknown;
  let emittedSelection: unknown;

  const host: V4CommandCoreHost = {
    getRecord: () => undefined,
    ensureModelReady: async () => {},
  };
  const record = {
    traceContext: { traceId: createTraceId() },
    app: {
      sessionId: "sess-speed",
      setModel: async (input: unknown) => {
        if (
          typeof input === "object" &&
          input !== null &&
          (input as { options?: { speed?: string } }).options?.speed === "fast"
        ) {
          throw new Error('Model speed "fast" is not supported by fixture-provider/fixture-model');
        }
        activeSelection = input as typeof activeSelection;
        return { thoughtLevel: "high" };
      },
      listThoughtLevels: () => ["low", "medium", "high"],
      getThoughtLevel: () => activeSelection.options?.reasoningLevel as string | undefined,
      setThoughtLevel: async (level: string) => {
        activeSelection = {
          ...activeSelection,
          options: { ...activeSelection.options, reasoningLevel: level },
        };
        return { thoughtLevel: level };
      },
      setFollowupMode: async (mode: string) => {
        appliedFollowupMode = mode;
      },
      runtime: {
        getSessionModelSelection: () => activeSelection,
        emitModelSelected: async (payload: unknown) => {
          emittedSelection = payload;
        },
        setExecutionState: async (state: unknown) => {
          appliedExecutionState = state;
        },
      },
    },
  } as unknown as V4SessionRecordView;

  await applyRequestedSessionConfig(host, record, {
    modelSelection: {
      providerId: "fixture-provider",
      modelId: "fixture-model",
      options: { reasoningLevel: "high", speed: "fast" },
    },
    mode: "yolo",
    planEnabled: false,
    followupMode: "guide",
  });

  assert.deepEqual(activeSelection, {
    providerId: "fixture-provider",
    modelId: "fixture-model",
    options: { reasoningLevel: "high" },
  });
  assert.ok(emittedSelection);
  assert.deepEqual(appliedExecutionState, { mode: "yolo", planEnabled: false });
  assert.equal(appliedFollowupMode, "guide");
});

test("WebSearchOutputSchema accepts normalized cache token reporting flags and chargedCredits", () => {
  const parsed = WebSearchOutputSchema.safeParse({
    query: "fixture release notes",
    results: [{ url: "https://example.com/notes", title: "Notes" }],
    sources: [{ url: "https://example.com/notes", title: "Notes" }],
    durationMs: 120,
    webSearchRequests: 1,
    modelUsage: {
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      cacheReadTokens: 20,
      cacheReadTokensReported: true,
      cacheWriteTokensReported: false,
      chargedCredits: 0.5,
    },
  });
  assert.equal(parsed.success, true);
});

test("browserControlPort.turnEnded is a no-op when scope was never opened or already closed", async () => {
  const { port } = browserFixture();
  assert.deepEqual(await port.turnEnded!({ sessionId: "root", turnId: "t-1" }), {
    phase: "completed",
  });

  const child = port.createChildScope!({ parentSessionId: "root", sessionId: "child-1" });
  await child.closeSession!({ sessionId: "child-1" });
  assert.deepEqual(await child.turnEnded!({ sessionId: "child-1", turnId: "t-1" }), {
    phase: "completed",
  });
  assert.deepEqual(await port.turnEnded!({ sessionId: "child-1", turnId: "t-1" }), {
    phase: "completed",
  });
});

test("empty protocol MCP array overrides disk fallback instead of returning undefined", () => {
  assert.deepEqual(protocolMcpServersToRuntimeMcpConfig([]), {
    enabled: true,
    servers: {},
  });
});
