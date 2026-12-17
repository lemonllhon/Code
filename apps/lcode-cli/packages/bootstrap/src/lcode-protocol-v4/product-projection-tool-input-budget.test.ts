import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type MessageWithParts, type SessionEvent } from "@lcode/contracts";
import {
  PROTOCOL_V4_LIMITS,
  applyConversationDeltas,
  type ConversationSnapshot,
  type ToolCallRow,
} from "@lcode/shared/lcode-protocol-v4";
import { ConversationTopicPublisher } from "./conversation-topic-publisher.js";
import { createConversationV4Gateway } from "../lcode-protocol/v4-bridge.js";
import type { LCodeProtocolAgentServerContext } from "../lcode-protocol/server-types.js";
import { ProductProjection } from "./product-projection.js";
import {
  projectBoundedToolInput,
  sliceStreamingToolInputAppend,
} from "./product-projection-tool-input-budget.js";
import { synthesizeEventsFromMessages } from "./transcript-hydration.js";

function makeEventFactory(sessionId: string, turnId: string) {
  let seq = 0;
  return (type: SessionEventType, payload: Record<string, unknown>, atMs?: number): SessionEvent =>
    ({
      id: `evt-${++seq}`,
      sessionId,
      traceId: "trace-budget",
      turnId,
      type,
      payload,
      timestamp: new Date(atMs ?? 1_700_000_000_000 + seq * 1_000),
      sequenceNumber: seq,
    }) as unknown as SessionEvent;
}

test("projectBoundedToolInput preserves small inputs verbatim and bounds oversized Write inputs safely", () => {
  const smallInput = { file_path: "src/app.ts", content: "export const ok = true;\n" };
  const smallProjected = projectBoundedToolInput(smallInput);
  assert.strictEqual(smallProjected.input, smallInput);
  assert.equal(smallProjected.inputText, JSON.stringify(smallInput));

  const hugeContent = `${"🚀line\n".repeat(40_000)}TAIL_MARKER_END`;
  const hugeInput = { file_path: "src/generated.ts", content: hugeContent };
  const bounded = projectBoundedToolInput(hugeInput);
  assert.notStrictEqual(bounded.input, hugeInput);
  assert.ok(
    Buffer.byteLength(bounded.inputText, "utf8") <= PROTOCOL_V4_LIMITS.toolInputFinalMaxBytes,
  );
  const parsed = JSON.parse(bounded.inputText) as { file_path: string; content: string };
  assert.deepEqual(bounded.input, parsed);
  assert.equal(parsed.file_path, "src/generated.ts");
  assert.match(parsed.content, /truncated \d+ bytes in projection/);
  assert.ok(parsed.content.includes("TAIL_MARKER_END"));
  // 确保不会在 UTF-16 代理对中间截断导致孤立代理项。
  assert.equal(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(parsed.content),
    false,
  );
});

test("60 consecutive 400KiB Write calls stay under 16MiB and converge across continuous & replayable", () => {
  const sessionId = "sess-huge-writes";
  const publisher = new ConversationTopicPublisher(sessionId, "epoch-1");
  const continuousSub = publisher.subscribe({
    connectionId: "desktop-1",
    deliveryProfile: "continuous",
  });
  const replayableSub = publisher.subscribe({
    connectionId: "mobile-1",
    deliveryProfile: "replayable",
  });
  let continuousView: ConversationSnapshot | null = structuredClone(publisher.getSnapshot());
  let replayableView: ConversationSnapshot | null = structuredClone(publisher.getSnapshot());
  const applyFrames = () => {
    for (const [subId, setView, getView] of [
      [
        continuousSub.ack.subscriptionId,
        (next: ConversationSnapshot) => {
          continuousView = next;
        },
        () => continuousView,
      ],
      [
        replayableSub.ack.subscriptionId,
        (next: ConversationSnapshot) => {
          replayableView = next;
        },
        () => replayableView,
      ],
    ] as const) {
      const reserved = publisher.reserveFlush(subId);
      if (!reserved) continue;
      const frame = reserved.frame;
      if (frame.payload.kind === "snapshot") {
        setView(structuredClone(frame.payload.snapshot));
      } else {
        const current = getView();
        assert.ok(current);
        setView({ ...applyConversationDeltas(current, frame.payload.deltas), seq: frame.toSeq });
      }
      assert.equal(reserved.commit(), true);
    }
  };

  const ev = makeEventFactory(sessionId, "turn-1");
  publisher.ingest(
    ev(SessionEventType.TurnStarted, {
      turnNumber: 1,
      messageId: "msg-user-1",
      input: "write 60 large files",
    }),
  );
  applyFrames();

  const payloadBody = "const row = 'abcdefghij0123456789';\n".repeat(11_500); // ~414 KiB
  assert.ok(Buffer.byteLength(payloadBody, "utf8") > 400 * 1024);

  for (let index = 0; index < 60; index += 1) {
    const toolCallId = `call-write-${index}`;
    const filePath = `src/pages/page-${index}.tsx`;
    const fullInput = { file_path: filePath, content: payloadBody };
    const serialized = JSON.stringify(fullInput);
    publisher.ingest(
      ev(SessionEventType.ModelStreaming, {
        kind: "tool_input_start",
        delta: "",
        done: false,
        toolCallId,
        toolName: "Write",
        assistantMessageId: "msg-asst-1",
      }),
    );
    publisher.ingest(
      ev(SessionEventType.ModelStreaming, {
        kind: "tool_input_delta",
        delta: serialized.slice(0, 120_000),
        done: false,
        toolCallId,
        toolName: "Write",
        assistantMessageId: "msg-asst-1",
      }),
    );
    publisher.ingest(
      ev(SessionEventType.ModelStreaming, {
        kind: "tool_input_end",
        delta: "",
        done: false,
        toolCallId,
        toolName: "Write",
        assistantMessageId: "msg-asst-1",
      }),
    );
    publisher.ingest(
      ev(SessionEventType.ModelStreaming, {
        kind: "tool_call",
        delta: "",
        done: false,
        toolCallId,
        toolName: "Write",
        input: fullInput,
        assistantMessageId: "msg-asst-1",
      }),
    );
    publisher.ingest(
      ev(SessionEventType.ToolCallScheduled, {
        toolCallId,
        toolName: "Write",
        assistantMessageId: "msg-asst-1",
        input: fullInput,
        schedule: { executionOrder: [toolCallId], parallelGroups: [[toolCallId]] },
      }),
    );
    publisher.ingest(
      ev(SessionEventType.ToolCallResult, {
        toolCallId,
        duration: 15,
        result: { success: true, content: `Wrote ${filePath}` },
      }),
    );
    applyFrames();
  }

  publisher.ingest(
    ev(SessionEventType.TurnComplete, {
      response: "done",
      tokenCount: 100,
      toolCallCount: 60,
      duration: 5000,
      resultType: "success",
    }),
  );
  applyFrames();

  assert.ok(
    publisher.getWireSnapshotLogicalBytes() < PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes,
    `wire snapshot bytes ${publisher.getWireSnapshotLogicalBytes()} should stay below 16MiB`,
  );
  assert.ok(continuousView);
  assert.ok(replayableView);
  assert.deepEqual(continuousView, replayableView);
  const lastToolRow = publisher
    .getSnapshot()
    .rows.window.find(
      (row): row is ToolCallRow => row.kind === "toolCall" && row.toolCallId === "call-write-59",
    );
  assert.ok(lastToolRow);
  assert.equal((lastToolRow.input as { file_path?: string }).file_path, "src/pages/page-59.tsx");
  assert.ok(
    Buffer.byteLength(lastToolRow.inputText, "utf8") <= PROTOCOL_V4_LIMITS.toolInputFinalMaxBytes,
  );
  assert.deepEqual(JSON.parse(lastToolRow.inputText), lastToolRow.input);
});

test("live projection and cold transcript hydration project identical bounded ToolCallRow", () => {
  const sessionId = "sess-equiv";
  const hugeInput = { file_path: "src/huge.ts", content: "x".repeat(300_000) };

  const live = new ProductProjection(sessionId, "epoch-live");
  const ev = makeEventFactory(sessionId, "turn-1");
  live.applyEvent(
    ev(SessionEventType.TurnStarted, {
      turnNumber: 1,
      messageId: "msg-u1",
      input: "write huge file",
    }),
  );
  live.applyEvent(
    ev(SessionEventType.ToolCallScheduled, {
      toolCallId: "call-1",
      toolName: "Write",
      assistantMessageId: "msg-a1",
      input: hugeInput,
      schedule: { executionOrder: ["call-1"], parallelGroups: [["call-1"]] },
    }),
  );
  live.applyEvent(
    ev(SessionEventType.ToolCallResult, {
      toolCallId: "call-1",
      duration: 12,
      result: { success: true, content: "ok" },
    }),
  );
  live.applyEvent(
    ev(SessionEventType.TurnComplete, {
      response: "",
      tokenCount: 10,
      toolCallCount: 1,
      duration: 20,
      resultType: "success",
    }),
  );

  const messages: MessageWithParts[] = [
    {
      info: {
        id: "msg-u1",
        sessionID: sessionId,
        role: "user",
        time: { created: 1_700_000_001_000 },
      },
      parts: [
        {
          id: "part-u1",
          messageID: "msg-u1",
          sessionID: sessionId,
          type: "text",
          text: "write huge file",
        },
      ],
    },
    {
      info: {
        id: "msg-a1",
        sessionID: sessionId,
        role: "assistant",
        parentID: "msg-u1",
        time: { created: 1_700_000_002_000, completed: 1_700_000_003_000 },
        finish: "stop",
      },
      parts: [
        {
          id: "part-t1",
          messageID: "msg-a1",
          sessionID: sessionId,
          type: "tool",
          callID: "call-1",
          tool: "Write",
          state: {
            status: "completed",
            input: hugeInput,
            output: "ok",
            title: "Write",
            metadata: {},
            time: { start: 1_700_000_002_100, end: 1_700_000_002_112 },
          },
        },
      ],
    },
  ] as unknown as MessageWithParts[];

  const cold = new ProductProjection(sessionId, "epoch-cold");
  const synthesized = synthesizeEventsFromMessages(messages, { sessionId });
  cold.beginHydrationReplay();
  for (const event of synthesized) cold.applyHydrationEvent(event);
  cold.completeHydrationReplay();

  const liveRow = live
    .getSnapshot()
    .rows.window.find((row): row is ToolCallRow => row.kind === "toolCall");
  const coldRow = cold
    .getSnapshot()
    .rows.window.find((row): row is ToolCallRow => row.kind === "toolCall");
  assert.ok(liveRow && coldRow);
  assert.deepEqual(coldRow.input, liveRow.input);
  assert.equal(coldRow.inputText, liveRow.inputText);
  assert.equal(coldRow.status, liveRow.status);
});

test("streaming tool input cap holds across deltas and cancelled closeOpenToolRows", () => {
  const sessionId = "sess-stream-cap";
  const projection = new ProductProjection(sessionId, "epoch-stream");
  const ev = makeEventFactory(sessionId, "turn-1");
  projection.applyEvent(
    ev(SessionEventType.TurnStarted, {
      turnNumber: 1,
      messageId: "msg-u1",
      input: "stream giant input",
    }),
  );
  projection.applyEvent(
    ev(SessionEventType.ModelStreaming, {
      kind: "tool_input_start",
      delta: "",
      done: false,
      toolCallId: "call-stream",
      toolName: "Write",
      assistantMessageId: "msg-a1",
    }),
  );
  for (let i = 0; i < 4; i += 1) {
    projection.applyEvent(
      ev(
        SessionEventType.ModelStreaming,
        {
          kind: "tool_input_delta",
          delta: "a".repeat(50_000),
          done: false,
          toolCallId: "call-stream",
          toolName: "Write",
          assistantMessageId: "msg-a1",
        },
        1_700_000_005_000 + i * 10,
      ),
    );
  }
  projection.applyEvent(
    ev(SessionEventType.TurnComplete, {
      response: "",
      tokenCount: 0,
      toolCallCount: 0,
      duration: 50,
      resultType: "cancelled",
    }),
  );
  const row = projection
    .getSnapshot()
    .rows.window.find((entry): entry is ToolCallRow => entry.kind === "toolCall");
  assert.ok(row);
  assert.equal(row.status, "cancelled");
  assert.ok(
    Buffer.byteLength(row.inputText, "utf8") <= PROTOCOL_V4_LIMITS.toolInputStreamingMaxBytes,
  );
  assert.equal(sliceStreamingToolInputAppend(row.inputText, "extra"), "");
});

test("v4 gateway terminates V4 native turn via Core stopActiveForegroundExecution when activeAbortController is absent", async () => {
  const sessionId = "sess-v4-fault-abort";
  const stopCalls: Array<{ reason?: string; abortReason?: unknown }> = [];
  const gatewayErrors: Array<{ scope: string; error: string }> = [];
  const context = {
    sessions: new Map([
      [
        sessionId,
        {
          // V4 原生 prompt 不再设置 activeAbortController，仅由 Core 持有前台取消域。
          activeAbortController: undefined,
          app: {
            sessionId,
            runtime: {
              stopActiveForegroundExecution: (options: {
                reason?: string;
                abortReason?: unknown;
              }) => {
                stopCalls.push(options);
                return { kind: "stopped", foregroundExecutionId: "fg-1" };
              },
            },
          },
          workspace: { workspacePath: "/fixture", workspaceKey: "/fixture" },
          eventStore: {},
        },
      ],
    ]),
    deps: { version: "0.16.9" },
    v4Interactions: new Map(),
    notify: () => {},
    logger: {
      child: () => context.logger,
      debug: () => {},
      info: () => {},
      warn: (_msg: string, ctx?: Record<string, unknown>) => {
        if (ctx?.event === "lcode_protocol.v4.gateway_error") {
          gatewayErrors.push({
            scope: String(ctx.scope ?? ""),
            error: String(ctx.error ?? ""),
          });
        }
      },
      error: () => {},
    },
  } as unknown as LCodeProtocolAgentServerContext;

  const gateway = createConversationV4Gateway(context);
  const ev = makeEventFactory(sessionId, "turn-fault");
  gateway.ingest(
    sessionId,
    ev(SessionEventType.SessionTitleUpdated, {
      title: "x".repeat(PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes + 1024),
      source: "custom",
    }),
  );
  await new Promise((resolve) => setImmediate(resolve));

  const payloadErrors = gatewayErrors.filter(
    (entry) => entry.scope === "v4.projection.payloadTooLarge",
  );
  assert.equal(
    payloadErrors.length,
    1,
    `unexpected gatewayErrors: ${JSON.stringify(gatewayErrors)}`,
  );
  assert.equal(stopCalls.length, 1);
  assert.equal(stopCalls[0]!.reason, "proto.payloadTooLarge");
  const abortReason = stopCalls[0]!.abortReason as Record<string, unknown> | undefined;
  assert.ok(abortReason instanceof Error);
  assert.equal(abortReason.code, "proto.payloadTooLarge");
  assert.equal(abortReason.lcodeTurnFault, "lcode.externalTurnFault");
});
