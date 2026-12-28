import assert from "node:assert/strict";
import test from "node:test";
import {
  CompactPhase,
  CompactReason,
  CompactTrigger,
  CoreErrorType,
  createCoreError,
  createSessionId,
  modelMessageContentToText,
  type Model,
  type ModelInputMessage,
  type ModelRequest,
  type ModelSelection,
  type SessionEvent,
} from "@lcode/contracts";
import { estimateMessageTokens } from "../../compact/manual.js";
import { DEFAULT_IMAGE_MIN_TOKENS } from "../../compact/media-token-estimate.js";
import { BackgroundCompactCandidate } from "../../compact/background-candidate.js";
import { AgentRuntime } from "../agent-runtime.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { selectCompactEntries } from "../helpers/compact-selection.js";
import { projectCompactSummaryTranscript } from "../helpers/compact-summary-transcript.js";
import { activateBackgroundCompact, type RuntimeBackgroundCompact } from "./compact-background.js";
import { prepareCompactSummaryRequestMessages } from "./compact-active-helpers.js";
import { compactTurnRequestBeforeModelStep } from "./turn-loop.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";

function makeImageBlock(id: string, rawBytes = 1024, sourcePath?: string) {
  const uniquePrefix = Buffer.from(`img:${id}:`, "utf8").toString("base64").replace(/=+$/u, "");
  const base64Chars = Math.max(32, Math.ceil((rawBytes * 4) / 3));
  const payload = (uniquePrefix + "A".repeat(base64Chars)).slice(0, base64Chars);
  return {
    type: "image" as const,
    mediaType: "image/png",
    dataUrl: `data:image/png;base64,${payload}`,
    source: {
      id,
      kind: "inline" as const,
      mimeType: "image/png",
      placeholder: "Read image",
      sizeBytes: rawBytes,
      ...(sourcePath ? { path: sourcePath } : {}),
    },
  };
}

function countImagesInMessages(messages: readonly ModelInputMessage[]): number {
  return messages.reduce((sum, msg) => {
    if (!Array.isArray(msg.content)) return sum;
    return sum + msg.content.filter((b) => b.type === "image").length;
  }, 0);
}

function createWindowedModel(
  selection: ModelSelection,
  contextWindow: number,
  onGenerate: (request: ModelRequest) => Promise<{
    finishReason?: string;
    text: string;
    inputTokens?: number;
    outputTokens?: number;
  }>,
): Model {
  return {
    providerId: selection.providerId,
    modelId: selection.modelId,
    options: {},
    optionSpecs: {
      maxOutputTokens: { max: 8_192 },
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
      if (res.text.length > 0) {
        yield { type: "text_start", id: "t1" };
        yield { type: "text_delta", id: "t1", text: res.text };
        yield { type: "text_end", id: "t1" };
      }
      yield {
        type: "finish",
        finishReason: res.finishReason ?? "stop",
        usage: {
          inputTokens: res.inputTokens ?? 200,
          outputTokens: res.outputTokens ?? 20,
          totalTokens: (res.inputTokens ?? 200) + (res.outputTokens ?? 20),
        },
      };
    },
    generateText: async (request) => {
      const res = await onGenerate(request);
      return {
        text: res.text,
        finishReason: res.finishReason ?? "stop",
        usage: {
          inputTokens: res.inputTokens ?? 200,
          outputTokens: res.outputTokens ?? 20,
          totalTokens: (res.inputTokens ?? 200) + (res.outputTokens ?? 20),
        },
      };
    },
  };
}

test("C15: estimateMessageTokens accounts for image tokens and enforces maxPreservedTokens on image-heavy tails", () => {
  const smallImageTokens = estimateMessageTokens([
    { role: "user", content: [makeImageBlock("small", 10_000)] },
  ]);
  const largeImageTokens = estimateMessageTokens([
    { role: "user", content: [makeImageBlock("large", 1_000_000)] },
  ]);
  const offloadedTextTokens = estimateMessageTokens([
    {
      role: "tool",
      content: [
        {
          type: "text",
          text: "[Historical media offloaded (mediaType=image/png, source=/repo/a.png); call Read on source if visual re-inspection is required]",
        },
      ],
    },
  ]);

  assert.ok(smallImageTokens >= DEFAULT_IMAGE_MIN_TOKENS);
  assert.ok(largeImageTokens > smallImageTokens);
  assert.ok(offloadedTextTokens < 100);

  // 4 rounds, each holding 4 large images (~16k tokens per round); maxPreservedTokens = 20k must preserve at most 1 round
  const entries = [
    { message: { role: "user" as const, content: "Inspect screenshots" } },
    ...Array.from({ length: 4 }, (_, idx) => [
      {
        message: {
          role: "assistant" as const,
          content: "",
          toolCalls: [{ id: `tc-${idx}`, name: "Read", input: { file_path: `/repo/s${idx}.png` } }],
        },
      },
      {
        message: {
          role: "tool" as const,
          toolCallId: `tc-${idx}`,
          toolName: "Read",
          content: [
            makeImageBlock(`r${idx}-a`, 900_000),
            makeImageBlock(`r${idx}-b`, 900_000),
            makeImageBlock(`r${idx}-c`, 900_000),
            makeImageBlock(`r${idx}-d`, 900_000),
          ],
        },
      },
    ]).flat(),
  ];

  const selection = selectCompactEntries({
    entries,
    maxPreservedTokens: 20_000,
    trigger: CompactTrigger.Auto,
  });
  assert.equal(selection.groupsPreserved, 1);
});

test("C15: compact summary projects media before transcript role rewrite and aggressive mode strips surviving media", async () => {
  const { runtime, model } = createMockRuntime();
  Object.assign(model.properties, {
    inputFormat: {
      supportsAudio: false,
      supportsImage: true,
      supportsPdf: true,
      supportsText: true,
      supportsVideo: false,
    },
  });

  // 4 tool groups (oldest group has 2 parallel screenshots): sliding window keeps latest 3 groups and offloads oldest group with paired file_path
  const entries = [
    { message: { role: "user" as const, content: "Review 4 screenshot batches" } },
    {
      message: {
        role: "assistant" as const,
        content: "",
        toolCalls: [
          { id: "old-1", name: "Read", input: { file_path: "/repo/batch1-a.png" } },
          { id: "old-2", name: "Read", input: { file_path: "/repo/batch1-b.png" } },
        ],
      },
    },
    {
      message: {
        role: "tool" as const,
        toolCallId: "old-1",
        toolName: "Read",
        content: [makeImageBlock("b1-a", 500)],
      },
    },
    {
      message: {
        role: "tool" as const,
        toolCallId: "old-2",
        toolName: "Read",
        content: [makeImageBlock("b1-b", 500)],
      },
    },
    ...Array.from({ length: 3 }, (_, idx) => [
      {
        message: {
          role: "assistant" as const,
          content: "",
          toolCalls: [
            { id: `new-${idx}`, name: "Read", input: { file_path: `/repo/batch${idx + 2}.png` } },
          ],
        },
      },
      {
        message: {
          role: "tool" as const,
          toolCallId: `new-${idx}`,
          toolName: "Read",
          content: [makeImageBlock(`b-${idx + 2}`, 500)],
        },
      },
    ]).flat(),
  ];

  const { messages: normalSummary } = await prepareCompactSummaryRequestMessages(runtime, entries, {
    compactModel: model,
    compactPrompt: "Summarize",
    modelTraceContext: runtime.rootTraceContext,
    stripMediaForSummary: false,
    useNative: false,
  });
  const joinedNormalText = normalSummary
    .map((m) => modelMessageContentToText(m.content))
    .join("\n");
  assert.match(joinedNormalText, /source=\/repo\/batch1-a\.png/u);
  assert.match(joinedNormalText, /source=\/repo\/batch1-b\.png/u);
  assert.equal(countImagesInMessages(normalSummary), 3);

  const aggressiveTranscript = projectCompactSummaryTranscript(
    [
      {
        role: "user",
        content: [
          { type: "text", text: "See screenshot" },
          makeImageBlock("agg-1", 500, "/repo/agg.png"),
        ],
      },
      { role: "user", content: "Summarize now" },
    ],
    { aggressive: true },
  );
  assert.equal(countImagesInMessages(aggressiveTranscript), 0);
  assert.match(
    modelMessageContentToText(aggressiveTranscript[0]!.content),
    /\[image: \/repo\/agg\.png\]/u,
  );
});

test("C15: compact summary strips images on ModelContextExceeded, length-empty finish, and background candidate media errors", async () => {
  for (const mode of ["context_exceeded", "length_empty", "background_context_exceeded"] as const) {
    const seenImageCounts: number[] = [];
    const { runtime, model } = createMockRuntime();
    Object.assign(
      model,
      createWindowedModel(
        { providerId: "vision", modelId: "compact-test" },
        128_000,
        async (request) => {
          const images = countImagesInMessages(request.messages);
          seenImageCounts.push(images);
          if (images > 0) {
            if (mode === "length_empty") {
              return { finishReason: "length", text: "" };
            }
            throw createCoreError(
              CoreErrorType.ModelContextExceeded,
              "prompt is too long: 150000 tokens > 128000 maximum",
            );
          }
          return { text: "<summary>Recovered compact summary without raw images.</summary>" };
        },
      ),
    );
    runtime.messageHistory.addUser("Start visual audit");
    runtime.messageHistory.addAssistant("", [
      { id: "c1", name: "Read", input: { file_path: "/repo/screen-1.png" } },
    ]);
    runtime.messageHistory.addToolResult(
      "c1",
      "Read",
      [makeImageBlock("i1", 2048, "/repo/screen-1.png")],
      true,
    );
    runtime.messageHistory.addAssistant("Analyzed screen 1.");
    runtime.messageHistory.addUser("Continue");
    runtime.messageHistory.addAssistant("Done step 2.");

    const result = await runtime.compactActiveConversation(
      undefined,
      runtime.rootTraceContext,
      [],
      {
        backgroundCandidate: mode === "background_context_exceeded",
        model,
        trigger: CompactTrigger.Manual,
      },
    );
    assert.equal(result.outcome, "compacted");
    assert.deepEqual(seenImageCounts, [1, 0]);
  }
});

test("C15: main turn ModelContextExceeded offloads historical media before compaction and 413 steps down across 2 bounded retries", async () => {
  // Part A: ModelContextExceeded with 2 historical images -> offloads historical media to 0 and succeeds without compacting
  const seenContextImageCounts: number[] = [];
  let summaryCalls = 0;
  const runtimeA = new AgentRuntime(
    createSessionId("ctx-media-offload"),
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
      modelSelection: { providerId: "vision", modelId: "ctx-test" },
    },
    {
      eventStore: {
        append: async (event: SessionEvent) => event,
        getEvents: async () => [],
      } as never,
      modelFactory: ({ selection }) =>
        createWindowedModel(selection, 128_000, async (request) => {
          const images = countImagesInMessages(request.messages);
          seenContextImageCounts.push(images);
          if (images > 0) {
            throw createCoreError(
              CoreErrorType.ModelContextExceeded,
              "context_length_exceeded: too many visual tokens",
            );
          }
          return { text: "Completed after offloading historical screenshots." };
        }),
    },
  );
  const internalA = runtimeA as never as AgentRuntimeInternal;
  const origCompact = internalA.compactActiveConversation.bind(internalA);
  internalA.compactActiveConversation = async (...args) => {
    summaryCalls += 1;
    return await origCompact(...args);
  };
  await internalA.ensureContextInitialized(internalA.rootTraceContext);
  internalA.messageHistory.addUser("Inspect two screenshots");
  internalA.messageHistory.addAssistant("", [
    { id: "m1", name: "Read", input: { file_path: "/repo/a.png" } },
    { id: "m2", name: "Read", input: { file_path: "/repo/b.png" } },
  ]);
  internalA.messageHistory.addToolResult("m1", "Read", [makeImageBlock("ma", 2048)], true);
  internalA.messageHistory.addToolResult("m2", "Read", [makeImageBlock("mb", 2048)], true);
  internalA.messageHistory.addAssistant("Checked both screenshots.");

  const turnA = await runtimeA.executeTurn("Give final conclusion.");
  assert.equal(turnA.response, "Completed after offloading historical screenshots.");
  assert.deepEqual(seenContextImageCounts, [2, 0]);
  assert.equal(summaryCalls, 0);

  // Part B: 413 rejecting >0 historical images recovers across 2 bounded retries (4 -> 2 -> 0)
  const seen413ImageCounts: number[] = [];
  const runtimeB = new AgentRuntime(
    createSessionId("413-two-step-offload"),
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
      modelSelection: { providerId: "vision", modelId: "zero-historical-limit" },
    },
    {
      eventStore: {
        append: async (event: SessionEvent) => event,
        getEvents: async () => [],
      } as never,
      modelFactory: ({ selection }) =>
        createWindowedModel(selection, 128_000, async (request) => {
          const images = countImagesInMessages(request.messages);
          seen413ImageCounts.push(images);
          if (images > 0) {
            throw Object.assign(new Error("413 Payload Too Large: image limit exceeded"), {
              statusCode: 413,
              code: "too_many_images",
            });
          }
          return { text: "Recovered at 0 historical images on second offload retry." };
        }),
    },
  );
  const internalB = runtimeB as never as AgentRuntimeInternal;
  await internalB.ensureContextInitialized(internalB.rootTraceContext);
  internalB.messageHistory.addUser("Inspect four screenshots");
  internalB.messageHistory.addAssistant("", [
    { id: "p1", name: "Read", input: { file_path: "/repo/1.png" } },
    { id: "p2", name: "Read", input: { file_path: "/repo/2.png" } },
    { id: "p3", name: "Read", input: { file_path: "/repo/3.png" } },
    { id: "p4", name: "Read", input: { file_path: "/repo/4.png" } },
  ]);
  for (const idx of [1, 2, 3, 4]) {
    internalB.messageHistory.addToolResult(
      `p${idx}`,
      "Read",
      [makeImageBlock(`p${idx}`, 1024)],
      true,
    );
  }
  internalB.messageHistory.addAssistant("Loaded 4 frames.");

  const turnB = await runtimeB.executeTurn("Finish summary.");
  assert.equal(turnB.response, "Recovered at 0 historical images on second offload retry.");
  assert.deepEqual(seen413ImageCounts, [4, 2, 0]);
});

test("C16: activateBackgroundCompact discards oversized appended tail, and soft-budget / background activations never double-count or pollute rapid-refill breaker", async () => {
  const { runtime, model } = createMockRuntime({ compact: { enabled: true } });
  Object.assign(model.properties, { contextWindow: 40_000 });
  runtime.sessionStore = {
    getSession: async () => ({}),
    messages: async () => [],
  } as never;

  const baseEntries = [
    { message: { role: "user" as const, content: "Round 1" } },
    { message: { role: "assistant" as const, content: "Answer 1" } },
  ];
  const hugeAppendedEntry = {
    message: { role: "user" as const, content: "X".repeat(120_000) },
  };
  const slot: RuntimeBackgroundCompact = new BackgroundCompactCandidate();
  const readyIdentity = {
    branch: runtime.branchGeneration,
    model: JSON.stringify([
      model.providerId,
      model.modelId,
      model.options,
      model.properties,
      model.nativeCompactionCapability,
      model.executionPolicy,
      model.privacyScope,
    ]),
    entries: baseEntries,
  };
  slot.restore(readyIdentity, {
    context: {
      activeEntries: baseEntries,
      attempt: 1,
      compactModel: model,
      compactReason: CompactReason.ContextLimit,
      compactTimeline: {
        compactReason: CompactReason.ContextLimit,
        messageId: "msg-bg" as never,
        operationId: "op-bg",
        partId: "part-bg" as never,
        phase: CompactPhase.PreRequest,
        preCompactTokenCount: 1_000,
        startedAt: Date.now(),
        trigger: CompactTrigger.Auto,
      },
      compactTools: [],
      customInstructions: undefined,
      events: [],
      maxAttempts: 1,
      options: { activeEntries: baseEntries, backgroundCandidate: true, model },
      phase: CompactPhase.PreRequest,
      preCompactTokenCount: 1_000,
      trigger: CompactTrigger.Auto,
      turnTraceContext: runtime.rootTraceContext,
      useMidConversationSystem: true,
    },
    lastMessageId: undefined,
    summary: {
      currentSelection: {
        entriesForSummary: baseEntries,
        groupsPreserved: 1,
        preservedEntries: [baseEntries[1]!],
        totalGroups: 1,
      },
      entriesToSummarize: baseEntries,
      modelTraceContext: runtime.rootTraceContext,
      preservedEntries: [baseEntries[1]!],
      result: { finishReason: "stop", text: "<summary>ok</summary>" },
    },
  });
  runtime.backgroundCompact = slot;

  // Oversized appended tail (> maxPreservedTokens) must cause activateBackgroundCompact to skip and return false
  const activated = await activateBackgroundCompact(
    runtime,
    {
      compactReason: CompactReason.ContextLimit,
      model,
      modelStepIndex: 1,
      phase: CompactPhase.MidTurn,
      rapidRefill: { consecutiveRapidRefills: 0, shouldBlock: false, toolTurnsSinceCompact: 0 },
      turnRequestState: {
        branchGeneration: runtime.branchGeneration,
        entries: [...baseEntries, hugeAppendedEntry],
        outputTokenContinuationCount: 0,
      },
    },
    runtime.rootTraceContext,
    [],
  );
  assert.equal(activated, false);

  // Soft-budget autoCompact in compactTurnRequestBeforeModelStep must NOT increment compactTracking
  const softState = {
    compactTracking: undefined,
    events: [],
    historyRoundCount: 0,
    model,
    modelStepCount: 1,
    turnAbortSignal: new AbortController().signal,
    turnRequestState: {
      branchGeneration: runtime.branchGeneration,
      entries: baseEntries,
      outputTokenContinuationCount: 0,
    },
    turnTraceContext: runtime.rootTraceContext,
  } as unknown as RegularTurnLoopState;

  runtime.microcompactIfNeeded = async () => {};
  runtime.autoCompactIfNeeded = async (_trace, _events, _signal, ctx) => {
    ctx.lastCompactWasCapacityPressure = false;
    return "compacted";
  };

  await compactTurnRequestBeforeModelStep(runtime, softState);
  await compactTurnRequestBeforeModelStep(runtime, softState);
  assert.equal(softState.compactTracking, undefined);
  assert.equal(softState.historyRoundCount, 2);

  // Hard-capacity compactions advance compactTracking once per step and trip cleanly on the 3rd rapid refill
  runtime.autoCompactIfNeeded = async (_trace, _events, _signal, ctx) => {
    if (ctx.rapidRefill.shouldBlock) return "rapid_refill_blocked";
    ctx.lastCompactWasCapacityPressure = true;
    return "compacted";
  };

  await compactTurnRequestBeforeModelStep(runtime, softState); // baseline: 0
  assert.equal(softState.compactTracking?.consecutiveRapidRefills, 0);
  await compactTurnRequestBeforeModelStep(runtime, softState); // refill #1
  assert.equal(softState.compactTracking?.consecutiveRapidRefills, 1);
  await compactTurnRequestBeforeModelStep(runtime, softState); // refill #2
  assert.equal(softState.compactTracking?.consecutiveRapidRefills, 2);
  await assert.rejects(
    () => compactTurnRequestBeforeModelStep(runtime, softState), // refill #3 -> blocked
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes("Autocompact stopped because the context refilled"),
  );
});
