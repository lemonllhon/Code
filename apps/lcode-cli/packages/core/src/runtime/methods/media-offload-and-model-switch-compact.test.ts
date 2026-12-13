import assert from "node:assert/strict";
import test from "node:test";
import {
  createSessionId,
  modelMessageContentToText,
  type Model,
  type ModelInputMessage,
  type ModelRequest,
  type ModelSelection,
  type SessionEvent,
} from "@lcode/contracts";
import { AgentRuntime } from "../agent-runtime.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { projectMessagesForMediaBudget } from "../helpers/media-budget.js";

function makePngBlock(id: string, byteSize = 256, sourcePath?: string) {
  const payload = "A".repeat(Math.max(16, byteSize));
  return {
    type: "image" as const,
    mediaType: "image/png",
    dataUrl: `data:image/png;base64,${payload}`,
    source: {
      id,
      kind: "inline" as const,
      mimeType: "image/png",
      placeholder: "Read image",
      ...(sourcePath ? { path: sourcePath } : {}),
    },
  };
}

function createWindowedModel(
  selection: ModelSelection,
  contextWindow: number,
  onGenerate: (request: ModelRequest) => Promise<{
    text: string;
    inputTokens?: number;
    outputTokens?: number;
    toolCalls?: Array<{ id: string; name: string; input: Record<string, unknown> }>;
  }>,
): Model {
  return {
    providerId: selection.providerId,
    modelId: selection.modelId,
    options: {},
    optionSpecs: {
      maxOutputTokens: { max: 8192 },
      reasoningLevel: { values: [] },
    },
    properties: {
      contextWindow,
      inputFormat: {
        supportsAudio: false,
        supportsImage: true,
        supportsPdf: true,
        supportsText: true,
        supportsVideo: false,
      },
      outputFormat: { supportsText: true },
      supportsToolCall: true,
      supportsMidConversationSystem: true,
    },
    async *streamText(request) {
      const res = await onGenerate(request);
      const inputTokens = res.inputTokens ?? 100;
      const outputTokens = res.outputTokens ?? 20;
      if (res.text.length > 0) {
        yield { type: "text_start", id: "t1" };
        yield { type: "text_delta", id: "t1", text: res.text };
        yield { type: "text_end", id: "t1" };
      }
      if (res.toolCalls) {
        for (const tc of res.toolCalls) {
          yield { type: "tool_call", toolCall: tc };
        }
      }
      yield {
        type: "finish",
        finishReason: res.toolCalls?.length ? "tool-calls" : "stop",
        usage: {
          inputTokens,
          outputTokens,
          totalTokens: inputTokens + outputTokens,
        },
      };
    },
    generateText: async (request) => {
      const res = await onGenerate(request);
      const inputTokens = res.inputTokens ?? 100;
      const outputTokens = res.outputTokens ?? 20;
      return {
        text: res.text,
        ...(res.toolCalls ? { toolCalls: res.toolCalls } : {}),
        finishReason: res.toolCalls?.length ? "tool-calls" : "stop",
        usage: {
          inputTokens,
          outputTokens,
          totalTokens: inputTokens + outputTokens,
        },
      };
    },
  };
}

test("sliding-window media offload retains latest 3 media groups and offloads older tool images with exact paired file_path source without mutating originals", () => {
  const messages: ModelInputMessage[] = [
    { role: "user", content: "Inspect 5 screenshots across 5 steps" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "tc-1", name: "Read", input: { file_path: "/repo/screens/step1.png" } }],
    },
    { role: "tool", toolCallId: "tc-1", toolName: "Read", content: [makePngBlock("img-1")] },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "tc-2", name: "Read", input: { file_path: "/repo/screens/step2.png" } }],
    },
    { role: "tool", toolCallId: "tc-2", toolName: "Read", content: [makePngBlock("img-2")] },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "tc-3", name: "Read", input: { file_path: "/repo/screens/step3.png" } }],
    },
    { role: "tool", toolCallId: "tc-3", toolName: "Read", content: [makePngBlock("img-3")] },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "tc-4", name: "Read", input: { file_path: "/repo/screens/step4.png" } }],
    },
    { role: "tool", toolCallId: "tc-4", toolName: "Read", content: [makePngBlock("img-4")] },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "tc-5", name: "Read", input: { file_path: "/repo/screens/step5.png" } }],
    },
    { role: "tool", toolCallId: "tc-5", toolName: "Read", content: [makePngBlock("img-5")] },
    {
      role: "user",
      content: [
        { type: "text", text: "Compare with current attachment" },
        makePngBlock("user-current", 256, "/repo/screens/current.png"),
      ],
    },
  ];

  const snapshotBefore = structuredClone(messages);
  const projected = projectMessagesForMediaBudget(messages, {
    latestRealUserMessageIndex: messages.length - 1,
  });

  // Originals untouched (UI history thumbnails stay 100% lossless)
  assert.deepEqual(messages, snapshotBefore);

  // Oldest 2 groups (tc-1, tc-2) offloaded; latest 3 tool groups (tc-3, tc-4, tc-5) + current user image retained = 4 retained, 2 omitted
  assert.equal(projected.omittedMediaCount, 2);
  assert.equal(projected.retainedMediaCount, 4);

  const tc1Text = modelMessageContentToText(projected.messages[2]!.content);
  const tc2Text = modelMessageContentToText(projected.messages[4]!.content);
  assert.match(
    tc1Text,
    /\[Historical media offloaded \(mediaType=image\/png, source=\/repo\/screens\/step1\.png\); call Read on source if visual re-inspection is required\]/,
  );
  assert.match(
    tc2Text,
    /\[Historical media offloaded \(mediaType=image\/png, source=\/repo\/screens\/step2\.png\); call Read on source if visual re-inspection is required\]/,
  );

  // Latest 3 tool groups and current user attachment retain real image blocks
  for (const retainedIdx of [6, 8, 10, 11]) {
    const content = projected.messages[retainedIdx]!.content;
    assert.ok(Array.isArray(content) && content.some((b) => b.type === "image"));
  }
});

test("reactive media-limit / 413 error offloads oldest retained historical media and succeeds in 1 bounded retry", async () => {
  const storedEvents: SessionEvent[] = [];
  const seenImageCounts: number[] = [];

  const runtime = new AgentRuntime(
    createSessionId("reactive-media-offload"),
    {
      workingDirectory: "/repo",
      workspacePath: "/repo",
      mode: "yolo",
      modelStreaming: "off",
      compact: { enabled: false },
      memory: { enabled: false },
      mcp: { enabled: false },
      subagents: { enabled: false },
      titleGeneration: { enabled: false },
      modelSelection: { providerId: "vision", modelId: "strict-2-img-model" },
    },
    {
      eventStore: {
        append: async (event: SessionEvent) => {
          const stored = { ...event, sequenceNumber: storedEvents.length + 1 };
          storedEvents.push(stored);
          return stored;
        },
        getEvents: async () => storedEvents,
      } as never,
      modelFactory: ({ selection }) =>
        createWindowedModel(selection, 128_000, async (request) => {
          const imgCount = request.messages.reduce((sum, msg) => {
            if (!Array.isArray(msg.content)) return sum;
            return sum + msg.content.filter((b) => b.type === "image").length;
          }, 0);
          seenImageCounts.push(imgCount);
          if (imgCount > 2) {
            const err = Object.assign(
              new Error("413 Payload Too Large: too many images in request (max 2)"),
              { statusCode: 413, code: "too_many_images" },
            );
            throw err;
          }
          return { text: "Visual comparison completed within 2-image provider limit." };
        }),
    },
  );

  const internal = runtime as never as AgentRuntimeInternal;
  await internal.ensureContextInitialized(internal.rootTraceContext);
  internal.messageHistory.addUser("Check 3 recent frames");
  internal.messageHistory.addAssistant("", [
    { id: "img-a", name: "Read", input: { file_path: "/repo/frame-a.png" } },
    { id: "img-b", name: "Read", input: { file_path: "/repo/frame-b.png" } },
    { id: "img-c", name: "Read", input: { file_path: "/repo/frame-c.png" } },
  ]);
  internal.messageHistory.addToolResult("img-a", "Read", [makePngBlock("a")], true);
  internal.messageHistory.addToolResult("img-b", "Read", [makePngBlock("b")], true);
  internal.messageHistory.addToolResult("img-c", "Read", [makePngBlock("c")], true);
  internal.messageHistory.addAssistant("Loaded 3 frames.");

  const turn = await runtime.executeTurn("Summarize the latest frame difference.");
  assert.equal(turn.response, "Visual comparison completed within 2-image provider limit.");
  // First attempt had 3 images -> hit 413 -> reactive offload trimmed historical budget to <= 2 -> succeeded on 1 retry!
  assert.equal(seenImageCounts.length, 2);
  assert.equal(seenImageCounts[0], 3);
  assert.ok(seenImageCounts[1]! <= 2);

  // MessageHistory canonical entries still hold all 3 original image blocks untouched
  const canonicalToolImages = internal.messageHistory
    .borrowReadOnlyRuntimeEntries()
    .filter(
      (entry) =>
        entry.kind !== "attachment" &&
        entry.message.role === "tool" &&
        Array.isArray(entry.message.content) &&
        entry.message.content.some((b) => b.type === "image"),
    );
  assert.equal(canonicalToolImages.length, 3);
});

test("switching mid-session from 200K model to 64K model pre-compacts using the 200K model before dispatching to the 64K model, with graceful fallback if 200K fails", async () => {
  const storedEvents: SessionEvent[] = [];
  const callSequence: Array<{ model: string; isCompact: boolean }> = [];

  const runtime = new AgentRuntime(
    createSessionId("model-switch-precompact"),
    {
      workingDirectory: "/repo",
      workspacePath: "/repo",
      mode: "yolo",
      modelStreaming: "off",
      compact: { enabled: true },
      memory: { enabled: false },
      mcp: { enabled: false },
      subagents: { enabled: false },
      titleGeneration: { enabled: false },
      modelSelection: { providerId: "cloud", modelId: "large-200k" },
    },
    {
      eventStore: {
        append: async (event: SessionEvent) => {
          const stored = { ...event, sequenceNumber: storedEvents.length + 1 };
          storedEvents.push(stored);
          return stored;
        },
        getEvents: async () => storedEvents,
      } as never,
      modelFactory: ({ selection }) => {
        const windowSize = selection.modelId === "large-200k" ? 200_000 : 64_000;
        return createWindowedModel(selection, windowSize, async (request) => {
          const allText = request.messages
            .map((m) => modelMessageContentToText(m.content))
            .join("\n");
          const isCompact =
            (request.tools?.length ?? 0) === 0 &&
            (allText.includes("summary") || allText.includes("Summarize") || allText.includes("<summary>"));
          callSequence.push({
            model: `${selection.providerId}/${selection.modelId}`,
            isCompact,
          });
          if (selection.modelId === "small-64k" && allText.includes("EARLY_95K_PAYLOAD_MARKER")) {
            throw Object.assign(new Error("context_length_exceeded on 64K model"), {
              code: "context_length_exceeded",
            });
          }
          if (isCompact) {
            return {
              text: "<summary>Compacted 95K architecture investigation into concise facts.</summary>",
              inputTokens: 1_200,
              outputTokens: 300,
            };
          }
          if (selection.modelId === "large-200k") {
            const isEarlyTurn =
              !allText.includes("Turn 3 on 200K model") &&
              !allText.includes("Turn 4 on 200K model");
            // Simulate 95,000 tokens accumulated across early large-window exploration turns
            return {
              text: isEarlyTurn
                ? `Completed deep 200K analysis. EARLY_95K_PAYLOAD_MARKER ${"x".repeat(4_000)}`
                : "Ready to hand off concise plan.",
              inputTokens: 95_000,
              outputTokens: 1_500,
            };
          }
          return {
            text: "64K model answered smoothly on pre-compacted context.",
            inputTokens: 2_500,
            outputTokens: 120,
          };
        });
      },
    },
  );

  // Build enough turns on large-200k so history is compactable and has 95K provider-reported tokens
  await runtime.executeTurn("Turn 1 on 200K model: inspect module 1");
  await runtime.executeTurn("Turn 2 on 200K model: inspect module 2");
  await runtime.executeTurn("Turn 3 on 200K model: inspect module 3");
  await runtime.executeTurn("Turn 4 on 200K model: finalize plan");

  const callsBeforeSwitch = callSequence.length;

  // Now switch mid-session to small-64k (threshold = 64K - 8192 - 13000 = 42,808 < 95,000!)
  const switchedTurn = await runtime.executeTurn("Now implement the small fix on 64K model.", undefined, {
    intent: {
      kind: "sendText",
      modelSelection: { providerId: "cloud", modelId: "small-64k" },
    },
  });

  assert.equal(switchedTurn.response, "64K model answered smoothly on pre-compacted context.");
  const switchCalls = callSequence.slice(callsBeforeSwitch);
  assert.deepEqual(
    switchCalls,
    [
      { model: "cloud/large-200k", isCompact: true },
      { model: "cloud/small-64k", isCompact: false },
    ],
    "Expected pre-step compaction to run on large-200k before dispatching turn to small-64k",
  );
});

test("model-switch pre-compaction falls back gracefully to destination model when previous large model fails", async () => {
  const storedEvents: SessionEvent[] = [];
  let failLargeModel = false;
  const compactModelsTried: string[] = [];

  const runtime = new AgentRuntime(
    createSessionId("model-switch-fallback"),
    {
      workingDirectory: "/repo",
      workspacePath: "/repo",
      mode: "yolo",
      modelStreaming: "off",
      compact: { enabled: true },
      memory: { enabled: false },
      mcp: { enabled: false },
      subagents: { enabled: false },
      titleGeneration: { enabled: false },
      modelSelection: { providerId: "cloud", modelId: "large-200k" },
    },
    {
      eventStore: {
        append: async (event: SessionEvent) => {
          const stored = { ...event, sequenceNumber: storedEvents.length + 1 };
          storedEvents.push(stored);
          return stored;
        },
        getEvents: async () => storedEvents,
      } as never,
      modelFactory: ({ selection }) => {
        const windowSize = selection.modelId === "large-200k" ? 200_000 : 64_000;
        return createWindowedModel(selection, windowSize, async (request) => {
          const isCompact = (request.tools?.length ?? 0) === 0;
          if (isCompact) {
            compactModelsTried.push(selection.modelId);
            if (selection.modelId === "large-200k" && failLargeModel) {
              throw new Error("401 Unauthorized: old provider key expired");
            }
            return {
              text: "<summary>Fallback summary generated cleanly.</summary>",
              inputTokens: 1_000,
              outputTokens: 200,
            };
          }
          if (selection.modelId === "large-200k") {
            return {
              text: `Large context output ${"y".repeat(4_000)}`,
              inputTokens: 90_000,
              outputTokens: 1_000,
            };
          }
          return { text: "Fallback destination turn succeeded.", inputTokens: 2_000, outputTokens: 80 };
        });
      },
    },
  );

  await runtime.executeTurn("Turn 1 on 200K");
  await runtime.executeTurn("Turn 2 on 200K");
  await runtime.executeTurn("Turn 3 on 200K");

  failLargeModel = true;
  const res = await runtime.executeTurn("Continue on 64K after old key expired.", undefined, {
    intent: {
      kind: "sendText",
      modelSelection: { providerId: "cloud", modelId: "small-64k" },
    },
  });
  assert.equal(res.response, "Fallback destination turn succeeded.");
  assert.deepEqual(compactModelsTried, ["large-200k", "small-64k"]);
});
