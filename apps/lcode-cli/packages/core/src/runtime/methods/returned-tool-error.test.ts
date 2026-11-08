import assert from "node:assert/strict";
import test from "node:test";
import type { MessagePart, MessageWithParts, ToolExecutionResult } from "@lcode/contracts";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { persistModelStepToolResults } from "./turn-tool-result-persistence.js";
import { createMessageHistory } from "../../agent/message-history.js";
import { hydrateMessageHistoryFromSession } from "../../agent/session-history-hydrator.js";
import { registerMcpTools } from "../../mcp/index.js";
import { executeTurnCommand } from "./turn.js";
import type { McpPort } from "@lcode/contracts";

test("a real MCP business failure retains its final cause and the main turn continues without replay", async () => {
  const tool = "mcp__fixture__shell";
  const { runtime, model, storedEvents } = createMockRuntime({
    mode: "yolo",
    toolAllowlist: [tool],
  });
  let calls = 0;
  const text =
    "fixture installer started\n" +
    "progress\n".repeat(200) +
    "ERROR: outbound route blocked\n[exit status 1]";
  registerMcpTools(
    runtime.registry,
    {
      callTool: async () => {
        calls++;
        return { content: [{ type: "text", text }], isError: true };
      },
    } as unknown as McpPort,
    [{ serverName: "fixture", toolName: "shell", inputSchema: { type: "object" } }],
  );
  let requests = 0;
  model.streamText = async function* (request) {
    requests++;
    if (requests === 1) {
      yield { type: "tool_call", toolCall: { id: "business-error", name: tool, input: {} } };
      yield { type: "finish", finishReason: "tool-calls", usage: {} };
      return;
    }
    const failure = request.messages.find(
      (m) => m.role === "tool" && m.toolCallId === "business-error",
    );
    assert.ok(failure?.isError);
    assert.match(JSON.stringify(failure.content), /outbound route blocked/);
    yield { type: "text_delta", text: "Remote script failed; execution was not repeated." };
    yield { type: "finish", finishReason: "stop", usage: {} };
  };
  const result = await executeTurnCommand.call(runtime, "fixture", undefined);
  assert.match(result.response, /not repeated/);
  assert.equal(calls, 1);
  assert.equal(requests, 2);
  assert.match(JSON.stringify(storedEvents), /outbound route blocked/);
});

test("returned MCP error persists media once and cold history reproduces the failed model result", async () => {
  const artifacts = new Map<string, string>();
  const persisted: MessagePart[] = [];
  const usage: unknown[] = [];
  const { runtime } = createMockRuntime({}, undefined, undefined, {
    sessionStore: {
      recordModelUsage() {},
      upsertTurnUsage() {},
      pruneUsage() {},
      upsertToolUsage: async (record: unknown) => {
        usage.push(record);
      },
    } as never,
    artifactStore: {
      writeToolResultArtifact: async ({ content }: { content: string }) => {
        const uri = `zcode-artifact://fixture/${artifacts.size}`;
        artifacts.set(uri, content);
        return { uri };
      },
      readToolResultArtifact: async ({ uri }: { uri: string }) => ({ content: artifacts.get(uri) }),
    } as never,
  });
  runtime.persistPart = async (part) => {
    persisted.push(part);
    return part;
  };
  runtime.emitFileMutationCheckpoint = async () => {};
  const result = {
    toolCallId: "fixture-call",
    toolName: "mcp__fixture__fail",
    success: false,
    output: {},
    modelContent: [
      { type: "text", text: "structured fixture failure" },
      { type: "image", mediaType: "image/png", dataUrl: "data:image/png;base64,eA==" },
    ],
    error: {
      type: "tool_execution_failed",
      code: "mcp_tool_error",
      message: "MCP tool returned an error.",
    },
    durationMs: 1,
    startedAt: new Date(1),
    completedAt: new Date(2),
  } as ToolExecutionResult;
  const state = {
    events: [],
    turnId: "fixture-turn",
    userMessageId: "user",
    turnAbortSignal: new AbortController().signal,
    turnRequestState: {
      branchGeneration: runtime.branchGeneration,
      entries: [],
      outputTokenContinuationCount: 0,
    },
  };
  await persistModelStepToolResults.call(
    runtime,
    state as never,
    { assistantMessageId: "assistant", modelTraceContext: runtime.rootTraceContext } as never,
    {
      results: [result],
      toolParts: new Map([
        ["fixture-call", { partID: "part", input: {}, startedAt: 1, declarationIndex: 0 }],
      ]) as never,
      toolCallById: new Map(),
      streamedResultsById: new Map(),
    },
  );
  assert.equal(artifacts.size, 1);
  assert.equal((usage[0] as { status: string }).status, "error");
  const part = persisted[0]!;
  assert.ok(part.type === "tool" && part.state.status === "error");
  const history = createMessageHistory();
  await hydrateMessageHistoryFromSession({
    history,
    artifactStore: runtime.artifactStore,
    messages: [
      { info: { id: "assistant", role: "assistant" }, parts: [part] },
    ] as MessageWithParts[],
  });
  const entry = history
    .toRuntimeEntries()
    .find((entry) => entry.kind !== "attachment" && entry.message.role === "tool");
  assert.ok(entry && entry.kind !== "attachment");
  assert.equal(entry.message.isError, true);
  assert.match(JSON.stringify(entry.message.content), /structured fixture failure/);
  assert.match(JSON.stringify(entry.message.content), /data:image\/png;base64,eA==/);
  assert.equal(artifacts.size, 1);
});
