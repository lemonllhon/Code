import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRuntime } from "@lcode/core";
import { createNodeFileSystemAdapter, createSqliteSessionStore } from "@lcode/adapters";
import {
  createInMemorySessionEventStore,
  createSessionId,
  type Model,
  type ModelStreamEvent,
} from "@lcode/contracts";
import { ConversationTopicPublisher } from "./conversation-topic-publisher.js";
import { synthesizeEventsFromMessages } from "./transcript-hydration.js";

function summarizeRows(
  rows: ReturnType<ConversationTopicPublisher["getRowsRange"]>["rows"],
): string[] {
  return rows.map((row) =>
    row.kind === "toolCall"
      ? `toolCall:${row.toolName}`
      : row.kind === "reasoning"
        ? `reasoning:${row.text}`
        : row.kind === "assistantText"
          ? `assistantText:${row.text}`
          : row.kind,
  );
}

test(
  "real AgentRuntime + SQLite keeps reasoning and text before during-stream Read in live and cold hydration",
  { timeout: 15_000 },
  async (t) => {
    const base = await realpath(tmpdir());
    const root = await mkdtemp(join(base, "lcode-stream-order-"));
    const sampleFile = join(root, "sample.txt");
    const outputFile = join(root, "out.txt");
    await writeFile(sampleFile, "hello stream order\n");
    const store = createSqliteSessionStore({ dbPath: join(root, "session.db") });
    const sessionId = createSessionId();
    const readPendingDuringStream = Promise.withResolvers<void>();
    const savePart = store.savePart.bind(store);
    let readPersistedBeforeFinish = false;
    let streamFinished = false;
    store.savePart = async (part, copyFrom) => {
      const result = await savePart(part, copyFrom);
      if (part.type === "tool" && part.tool === "Read" && part.state.status === "pending") {
        if (!streamFinished) readPersistedBeforeFinish = true;
        readPendingDuringStream.resolve();
      }
      return result;
    };

    let step = 0;
    const model = {
      providerId: "fixture",
      modelId: "fixture",
      options: {},
      optionSpecs: { maxOutputTokens: { max: 4096 }, reasoningLevel: { values: [] } },
      properties: {
        contextWindow: 128000,
        inputFormat: { supportsText: true },
        outputFormat: { supportsText: true },
        supportsToolCall: true,
        supportsMidConversationSystem: true,
      },
      streamText: async function* (): AsyncGenerator<ModelStreamEvent> {
        step += 1;
        if (step === 1) {
          yield { type: "start" };
          yield { type: "reasoning_start", id: "r-1" };
          yield { type: "reasoning_delta", id: "r-1", text: "先读取示例文件" };
          yield { type: "reasoning_end", id: "r-1" };
          yield { type: "text_start", id: "t-1" };
          yield { type: "text_delta", id: "t-1", text: "我先查看 sample.txt 再写入 out.txt。" };
          yield { type: "text_end", id: "t-1" };
          yield {
            type: "tool_call",
            toolCall: {
              id: "call-read-1",
              name: "Read",
              input: { file_path: sampleFile },
            },
          };
          yield {
            type: "tool_call",
            toolCall: {
              id: "call-write-2",
              name: "Write",
              input: { file_path: outputFile, content: "done\n" },
            },
          };
          // 确保 Read 已在模型流 finish 之前落盘 pending tool part，复现原缺陷窗口。
          await readPendingDuringStream.promise;
          streamFinished = true;
          yield { type: "finish", finishReason: "tool-calls", usage: {} };
          return;
        }
        yield { type: "start" };
        yield { type: "text_start", id: "t-2" };
        yield { type: "text_delta", id: "t-2", text: "全部完成。" };
        yield { type: "text_end", id: "t-2" };
        yield { type: "finish", finishReason: "stop", usage: {} };
      },
    } as unknown as Model;

    const livePublisher = new ConversationTopicPublisher(String(sessionId), "live-epoch");
    livePublisher.subscribe({ connectionId: "live-conn", deliveryProfile: "continuous" });

    const runtime = new AgentRuntime(
      sessionId,
      {
        workingDirectory: root,
        workspacePath: root,
        mode: "yolo",
        modelStreaming: "on",
        streamingToolExecution: "readOnly",
        modelSelection: { providerId: "fixture", modelId: "fixture" },
        compact: { enabled: false },
        memory: { enabled: false },
        mcp: { enabled: false },
        subagents: { enabled: false },
        titleGeneration: { enabled: false },
        toolAllowlist: ["Read", "Write"],
        nativeSearchEnhancementsEnabled: false,
      },
      {
        modelFactory: () => model,
        sessionStore: store,
        fileSystemPort: createNodeFileSystemAdapter(),
        eventStore: createInMemorySessionEventStore(),
        eventSink: {
          onSessionEvent: (event) => {
            livePublisher.ingest(event);
          },
        },
      },
    );
    t.after(async () => {
      runtime.beginShutdown();
      store.close();
      await rm(root, { recursive: true, force: true });
    });

    const admitted = await runtime.admitPrompt("检查并写入文件", undefined, {
      abortSignal: t.signal,
      inputId: "cmd-order-1",
    });
    assert.equal(admitted.kind, "started");
    if (admitted.kind !== "started") assert.fail("expected started admission");
    await admitted.completion;

    assert.equal(readPersistedBeforeFinish, true, "Read must persist during model stream");

    const storedMessages = await store.messages({ sessionID: sessionId });
    const firstAssistant = storedMessages.find((message) => message.info.role === "assistant");
    assert.ok(firstAssistant, "expected first assistant message");
    assert.deepEqual(
      firstAssistant.parts.map((part) => (part.type === "tool" ? `tool:${part.tool}` : part.type)),
      ["step-start", "reasoning", "text", "tool:Read", "tool:Write", "step-finish"],
    );

    const expectedOrder = [
      "turnHeader",
      "userInput",
      "reasoning:先读取示例文件",
      "assistantText:我先查看 sample.txt 再写入 out.txt。",
      "toolCall:Read",
      "toolCall:Write",
      "assistantText:全部完成。",
    ];
    assert.deepEqual(
      summarizeRows(livePublisher.getRowsRange({ limit: 60 }, "continuous").rows),
      expectedOrder,
    );

    for (const deliveryProfile of ["continuous", "replayable"] as const) {
      const coldPublisher = new ConversationTopicPublisher(String(sessionId), "cold-epoch");
      const sub = coldPublisher.subscribe({
        connectionId: `cold-${deliveryProfile}`,
        deliveryProfile,
      });
      coldPublisher.rehydrate(
        synthesizeEventsFromMessages(storedMessages, { sessionId: String(sessionId) }),
      );
      const flush = coldPublisher.reserveFlush(sub.ack.subscriptionId);
      assert.equal(flush?.frame.payload.kind, "snapshot");
      assert.equal(flush?.commit(), true);
      assert.deepEqual(
        summarizeRows(coldPublisher.getRowsRange({ limit: 60 }, deliveryProfile).rows),
        expectedOrder,
      );
    }
  },
);

test(
  "mid-stream cancellation after during-stream Read still persists reasoning and text before Read",
  { timeout: 15_000 },
  async (t) => {
    const base = await realpath(tmpdir());
    const root = await mkdtemp(join(base, "lcode-stream-cancel-order-"));
    const sampleFile = join(root, "sample.txt");
    await writeFile(sampleFile, "cancel fixture\n");
    const store = createSqliteSessionStore({ dbPath: join(root, "session.db") });
    const sessionId = createSessionId();
    const readPending = Promise.withResolvers<void>();
    const savePart = store.savePart.bind(store);
    store.savePart = async (part, copyFrom) => {
      const result = await savePart(part, copyFrom);
      if (part.type === "tool" && part.tool === "Read" && part.state.status === "pending") {
        readPending.resolve();
      }
      return result;
    };

    const model = {
      providerId: "fixture",
      modelId: "fixture",
      options: {},
      optionSpecs: { maxOutputTokens: { max: 4096 }, reasoningLevel: { values: [] } },
      properties: {
        contextWindow: 128000,
        inputFormat: { supportsText: true },
        outputFormat: { supportsText: true },
        supportsToolCall: true,
        supportsMidConversationSystem: true,
      },
      streamText: async function* (request: {
        abortSignal?: AbortSignal;
      }): AsyncGenerator<ModelStreamEvent> {
        yield { type: "start" };
        yield { type: "reasoning_start", id: "r-cancel" };
        yield { type: "reasoning_delta", id: "r-cancel", text: "取消前的思考" };
        yield { type: "reasoning_end", id: "r-cancel" };
        yield { type: "text_start", id: "t-cancel" };
        yield { type: "text_delta", id: "t-cancel", text: "取消前的正文" };
        yield { type: "text_end", id: "t-cancel" };
        yield {
          type: "tool_call",
          toolCall: {
            id: "call-read-cancel",
            name: "Read",
            input: { file_path: sampleFile },
          },
        };
        await readPending.promise;
        await new Promise<never>((_resolve, reject) => {
          const onAbort = () => reject(request.abortSignal?.reason ?? new Error("aborted"));
          if (request.abortSignal?.aborted) {
            onAbort();
            return;
          }
          request.abortSignal?.addEventListener("abort", onAbort, { once: true });
        });
      },
    } as unknown as Model;

    const runtime = new AgentRuntime(
      sessionId,
      {
        workingDirectory: root,
        workspacePath: root,
        mode: "yolo",
        modelStreaming: "on",
        streamingToolExecution: "readOnly",
        modelSelection: { providerId: "fixture", modelId: "fixture" },
        compact: { enabled: false },
        memory: { enabled: false },
        mcp: { enabled: false },
        subagents: { enabled: false },
        titleGeneration: { enabled: false },
        toolAllowlist: ["Read"],
        nativeSearchEnhancementsEnabled: false,
      },
      {
        modelFactory: () => model,
        sessionStore: store,
        fileSystemPort: createNodeFileSystemAdapter(),
        eventStore: createInMemorySessionEventStore(),
      },
    );
    t.after(async () => {
      runtime.beginShutdown();
      store.close();
      await rm(root, { recursive: true, force: true });
    });

    const admitted = await runtime.admitPrompt("取消时序验证", undefined, {
      abortSignal: t.signal,
      inputId: "cmd-cancel-order",
    });
    assert.equal(admitted.kind, "started");
    if (admitted.kind !== "started") assert.fail("expected started admission");
    await readPending.promise;
    runtime.stopActiveForegroundExecution();
    await admitted.completion.catch(() => undefined);

    const storedMessages = await store.messages({ sessionID: sessionId });
    const assistant = storedMessages.find((message) => message.info.role === "assistant");
    assert.ok(assistant, "expected assistant message");
    assert.deepEqual(
      assistant.parts.map((part) => (part.type === "tool" ? `tool:${part.tool}` : part.type)),
      ["step-start", "reasoning", "text", "tool:Read"],
    );

    const coldPublisher = new ConversationTopicPublisher(String(sessionId), "cold-cancel-epoch");
    coldPublisher.rehydrate(
      synthesizeEventsFromMessages(storedMessages, { sessionId: String(sessionId) }),
    );
    assert.deepEqual(summarizeRows(coldPublisher.getRowsRange({ limit: 60 }, "replayable").rows), [
      "turnHeader",
      "userInput",
      "reasoning:取消前的思考",
      "assistantText:取消前的正文",
      "toolCall:Read",
    ]);
  },
);
