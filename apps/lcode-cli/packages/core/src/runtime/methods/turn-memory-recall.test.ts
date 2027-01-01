import assert from "node:assert/strict";
import test from "node:test";
import { CompactPhase, createContextBuilder, TurnMachineImpl } from "../deps.js";
import type {
  FileSystemPort,
  MessageId,
  Model,
  SessionEvent,
  SessionId,
  TraceContext,
  TraceId,
  TurnId,
} from "../deps.js";

import {
  createRuntimeUserEntry,
  MessageHistoryImpl,
  systemReminderAttachmentEntry,
} from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { AgentRuntime } from "../agent-runtime.js";
import { buildRoleTeamRosterOverlay } from "../../subagent/role-roster-overlay.js";
import { createEvent } from "./events.js";
import {
  appendProjectMemoryRecallForTurn,
  beginTurnModelRequest,
  compactTurnRequestBeforeModelStep,
} from "./turn-loop.js";
import { persistTurnModelRequestEvent, runReactiveCompactAttempt } from "./turn-model-step.js";
import { refreshRunningPromptInstruction } from "./turn-request-projection.js";
import { createRegularTurnLoopState } from "./turn-loop-initialize.js";
import { buildContextHistoryEntries } from "./context-history-entries.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { executeTurnCommand } from "./turn.js";
import {
  filterTurnRecallOverlayEntries,
  resolveTurnRecallQuery,
  type RegularTurnLoopState,
  withTurnRecallOverlaysDetached,
} from "./turn-loop-state.js";

test("ordinary requests share their projected messages with the request event", () => {
  const state = createLoopState([createRuntimeUserEntry("task")]);
  const request = beginTurnModelRequest(
    { config: { subagents: { enabled: false } } } as AgentRuntimeInternal,
    state,
    true,
    [{ name: "Read" }],
  );
  assert.equal(request.recordedMessages, request.messages);
});

test("output continuations apply only the current project instruction", async () => {
  const { runtime, model, storedEvents } = createMockRuntime();
  const selection = { providerId: model.providerId, modelId: model.modelId };
  const first = {
    planId: "fixture",
    promptId: "rule",
    title: "Fixture",
    promptTitle: "Rule",
    version: 1,
    content: "Unique project instruction V1",
    selection,
  };
  // 按当前文本估算器缩小夹具窗口，只有长提示词所在的续轮会触发输出预算裁剪。
  Object.assign(model.properties, { contextWindow: 13000 });
  Object.assign(model.optionSpecs.maxOutputTokens, { max: 8000 });
  const caps: number[] = [];
  const second = {
    ...first,
    version: 2,
    content: "Unique project instruction V2" + "x".repeat(27000),
  };
  const instructions = [first, second, null];
  const sent: string[][] = [];
  const guidance = (messages: readonly { role: string; content: unknown }[]) =>
    messages
      .filter((message) => message.role === "system")
      .flatMap(
        (message) => String(message.content).match(/Unique project instruction V\d/gu) ?? [],
      );
  runtime.config.readProjectPromptPolicy = async () => ({
    enabled: true,
    instruction: instructions[sent.length] ?? null,
  });
  model.streamText = async function* (request) {
    sent.push(guidance(request.messages));
    caps.push(request.options?.maxOutputTokens ?? 0);
    yield { type: "text_start", id: "output" };
    yield { type: "text_delta", id: "output", text: `part ${sent.length}` };
    yield { type: "text_end", id: "output" };
    yield {
      type: "finish",
      finishReason: sent.length < 3 ? "length" : "stop",
      usage: { inputTokens: 600, outputTokens: 20 },
    };
  };
  await executeTurnCommand.call(runtime, "Write the report", undefined, {
    intent: { promptInstruction: first },
  });
  assert.deepEqual(sent, [[first.content], ["Unique project instruction V2"], []]);
  assert.equal(caps[0], 8000);
  assert.ok(caps[1]! > 0 && caps[1]! < 5000);
  assert.equal(caps[2], 8000);
  const events = storedEvents.filter((event) => event.type === "model_request");
  assert.equal(events.length, 3);
  for (const event of events) {
    const payload = event.payload as { messages: Parameters<typeof guidance>[0] };
    assert.deepEqual(guidance(payload.messages), []);
    assert.doesNotMatch(JSON.stringify(payload.messages), /Resume directly/u);
  }
});

test("recall query is only derived for a newly recorded real user message", () => {
  assert.equal(resolveTurnRecallQuery("  remember this  "), "remember this");
  assert.equal(resolveTurnRecallQuery("internal", { inputVisibility: "model-only" }), undefined);
  assert.equal(resolveTurnRecallQuery("already persisted", { skipInputRecord: true }), undefined);
  assert.equal(resolveTurnRecallQuery("scheduled", { automationId: "automation-1" }), undefined);
  assert.equal(resolveTurnRecallQuery("synthetic", { inputSource: "background_task" }), undefined);
  assert.equal(resolveTurnRecallQuery("   "), undefined);
});

test("overlay primitive reattaches both recall sources after compact success and failure", async () => {
  const canonical = createRuntimeUserEntry("canonical");
  const outputStyle = systemReminderAttachmentEntry("output_style", "style");
  const recall = systemReminderAttachmentEntry("memory_recall", "remembered fact");
  const sessionRecall = systemReminderAttachmentEntry("session_recall", "prior session fact");
  const state = {
    entries: [canonical, outputStyle, recall, sessionRecall],
    outputTokenContinuationCount: 0,
  };

  const recordedEntries = filterTurnRecallOverlayEntries(state.entries);
  assert.deepEqual(recordedEntries, [canonical, outputStyle]);
  assert.deepEqual(
    state.entries,
    [canonical, outputStyle, recall, sessionRecall],
    "live request remains unchanged",
  );

  await withTurnRecallOverlaysDetached(state, async () => {
    assert.deepEqual(state.entries, [canonical, outputStyle]);
    state.entries = [createRuntimeUserEntry("compact summary")];
  });

  assert.equal(state.entries.length, 3);
  assert.equal(state.entries[0]?.kind, undefined);
  assert.equal(state.entries[1], recall);
  assert.equal(state.entries[2], sessionRecall);

  const failingState = { entries: [canonical, sessionRecall], outputTokenContinuationCount: 0 };
  await assert.rejects(
    withTurnRecallOverlaysDetached(failingState, async () => {
      assert.deepEqual(failingState.entries, [canonical]);
      throw new Error("compact failed");
    }),
    /compact failed/u,
  );
  assert.deepEqual(failingState.entries, [canonical, sessionRecall]);
});

test("SAR-21 overlay detach preserves in-place position on non-compact steps and re-anchors on microcompact", async () => {
  const olderTool = createRuntimeUserEntry("older tool turn");
  const archivedTool = createRuntimeUserEntry("archived older tool turn");
  const user0 = createRuntimeUserEntry("current user turn");
  const recall = systemReminderAttachmentEntry("memory_recall", "remembered fact");
  const sessionRecall = systemReminderAttachmentEntry("session_recall", "prior session fact");
  const assistant0 = createRuntimeUserEntry("assistant tool step");
  const state = {
    entries: [olderTool, user0, recall, sessionRecall, assistant0],
    outputTokenContinuationCount: 0,
  };

  // 无压缩的常规工具步骤：保持原位，不把 recall 搬到 assistant0 尾部破坏缓存前缀。
  await withTurnRecallOverlaysDetached(state, async () => {
    assert.deepEqual(state.entries, [olderTool, user0, assistant0]);
  });
  assert.deepEqual(state.entries, [olderTool, user0, recall, sessionRecall, assistant0]);

  // 仅早期条目被 microcompact 改写、原锚点 user0 仍在时：仍挂回 user0 之后。
  await withTurnRecallOverlaysDetached(state, async () => {
    state.entries = [archivedTool, user0, assistant0];
  });
  assert.deepEqual(state.entries, [archivedTool, user0, recall, sessionRecall, assistant0]);
});

test("turn-loop micro and auto compact detach recall and restore it after canonical replacement", async () => {
  const canonical = createRuntimeUserEntry("canonical");
  const outputStyle = systemReminderAttachmentEntry("output_style", "style");
  const recall = systemReminderAttachmentEntry("memory_recall", "remembered fact");
  const microSummary = createRuntimeUserEntry("micro summary");
  const autoSummary = createRuntimeUserEntry("auto summary");
  const state = createLoopState([canonical, outputStyle, recall]);
  state.modelStepCount = 1;
  const calls: string[] = [];
  const runtime = {
    config: {},
    getTools: () => [],
    async microcompactIfNeeded(
      _trace: TraceContext,
      _events: SessionEvent[],
      _signal: AbortSignal,
      context: { phase: string; turnRequestState: RegularTurnLoopState["turnRequestState"] },
    ) {
      calls.push("micro");
      assert.equal(context.phase, CompactPhase.MidTurn);
      assert.deepEqual(context.turnRequestState.entries, [canonical, outputStyle]);
      context.turnRequestState.entries = [microSummary];
    },
    async autoCompactIfNeeded(
      _trace: TraceContext,
      _events: SessionEvent[],
      _signal: AbortSignal,
      context: {
        phase: string;
        turnRequestState: RegularTurnLoopState["turnRequestState"];
        lastCompactWasCapacityPressure?: boolean;
      },
    ) {
      calls.push("auto");
      assert.equal(context.phase, CompactPhase.MidTurn);
      assert.deepEqual(context.turnRequestState.entries, [microSummary]);
      context.turnRequestState.entries = [autoSummary];
      // 只有实际发生容量压缩才会计入快速回填保护。
      context.lastCompactWasCapacityPressure = true;
      return "compacted" as const;
    },
  } as unknown as AgentRuntimeInternal;

  await compactTurnRequestBeforeModelStep(runtime, state);

  assert.deepEqual(calls, ["micro", "auto"]);
  assert.deepEqual(state.turnRequestState.entries, [autoSummary, recall]);
  assert.equal(state.turnRequestState.entries[1], recall);
  assert.equal(state.historyRoundCount, 1);
  assert.deepEqual(state.compactTracking, {
    consecutiveRapidRefills: 0,
    toolTurnsSinceCompact: 0,
  });
});

test("turn-loop records and persists the filtered projection without mutating canonical history", async () => {
  const canonicalHistory = new MessageHistoryImpl();
  const canonical = createRuntimeUserEntry("canonical real user");
  const outputStyle = systemReminderAttachmentEntry("output_style", "style remains recorded");
  // 角色策略首次出现会写入正式历史。预置已有策略，同时验证请求投影不会重复追加它。
  const roster = systemReminderAttachmentEntry(
    "role_team_roster",
    buildRoleTeamRosterOverlay({ profiles: [], autoRoleDelegation: true }),
  );
  canonicalHistory.init([canonical, outputStyle, roster]);
  const canonicalBefore = JSON.stringify(canonicalHistory.borrowReadOnlyRuntimeEntries());
  const recall = systemReminderAttachmentEntry("memory_recall", "private recalled fact");
  const sessionRecall = systemReminderAttachmentEntry(
    "session_recall",
    "private prior-session fact",
  );
  const expectedEntries = [
    ...canonicalHistory.borrowReadOnlyRuntimeEntries(),
    recall,
    sessionRecall,
  ];
  const state = createLoopState([...expectedEntries]);
  const persisted: SessionEvent[] = [];
  const runtime = {
    appendEvent: async (event: SessionEvent) => {
      persisted.push(event);
    },
    config: {},
    createEvent,
    messageHistory: canonicalHistory,
    sessionId: "session-memory-recall" as SessionId,
  } as unknown as AgentRuntimeInternal;

  const request = beginTurnModelRequest(runtime, state, true, [{ name: "Agent" }]);
  assert.match(JSON.stringify(request.messages), /private recalled fact/u);
  assert.match(JSON.stringify(request.messages), /private prior-session fact/u);
  assert.doesNotMatch(JSON.stringify(request.recordedMessages), /private recalled fact/u);
  assert.doesNotMatch(JSON.stringify(request.recordedMessages), /private prior-session fact/u);
  assert.match(JSON.stringify(request.recordedMessages), /style remains recorded/u);
  assert.doesNotMatch(
    JSON.stringify(state.turnMachine.state.modelRequest?.messages),
    /private recalled fact|private prior-session fact/u,
  );
  assert.equal(request.requestEntries.at(-1), sessionRecall);
  assert.deepEqual(request.requestEntries, expectedEntries);
  assert.equal(JSON.stringify(canonicalHistory.borrowReadOnlyRuntimeEntries()), canonicalBefore);
  assert.doesNotMatch(canonicalBefore, /memory_recall|session_recall|private recalled fact/u);

  await persistTurnModelRequestEvent(runtime, state, {
    model: state.model,
    modelTraceContext: state.turnTraceContext,
    querySource: "main_turn",
    recordedMessages: request.recordedMessages,
    toolCount: 0,
  });
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0]?.type, "model_request");
  assert.equal(state.events[0], persisted[0]);
  assert.doesNotMatch(JSON.stringify(persisted[0]?.payload), /private recalled fact/u);
  assert.doesNotMatch(JSON.stringify(persisted[0]?.payload), /private prior-session fact/u);
  assert.match(JSON.stringify(persisted[0]?.payload), /style remains recorded/u);
});

test("bound guidance follows the built-in system prefix and changes only at request boundaries", () => {
  const input = createRuntimeUserEntry("task");
  const context = createContextBuilder({
    workingDirectory: "/fixture",
    envInfo: {
      cwd: "/fixture",
      platform: "fixture",
      shell: "fixture",
      osVersion: "fixture",
      nodeVersion: "fixture",
    },
  }).build();
  const entries = buildContextHistoryEntries(context);
  const prefixLength = context.systemMessages.length;
  const initial = {
    planId: "review",
    promptId: "review-body",
    title: "Review",
    promptTitle: "Review",
    version: 1,
    content: "Read the diff",
    selection: { providerId: TEST_MODEL.providerId, modelId: TEST_MODEL.modelId },
  };
  const replacement = { ...initial, version: 2, content: "Run the focused checks" };
  const active = {
    foregroundExecutionId: "execution",
    controller: new AbortController(),
    currentModelSelection: initial.selection,
    promptInstructionOverride: undefined as { instruction: typeof initial | null } | undefined,
  };
  const runtime = {
    activeForegroundExecution: active,
    config: { subagents: { enabled: false } },
  } as unknown as AgentRuntimeInternal;
  const request = (supportsMidConversationSystem: boolean) =>
    beginTurnModelRequest(
      runtime,
      {
        ...createLoopState([...entries, input]),
        model: {
          ...TEST_MODEL,
          properties: { ...TEST_MODEL.properties, supportsMidConversationSystem },
        },
        foregroundExecutionId: "execution",
        promptInstruction: initial,
      },
      false,
      [{ name: "Read" }],
    );
  const apply = (foregroundExecutionId: string, instruction: typeof initial | null) =>
    AgentRuntime.prototype.setExecutionPromptInstruction.call(runtime as unknown as AgentRuntime, {
      foregroundExecutionId,
      instruction,
    });
  const first = request(true);
  assert.equal(apply("old-execution", replacement), "stale");
  assert.equal(
    apply("execution", {
      ...replacement,
      selection: { ...replacement.selection, providerId: "different" },
    }),
    "modelMismatch",
  );
  assert.equal(apply("execution", replacement), "applied");
  const second = request(false);
  for (const [result, instruction] of [
    [first, initial],
    [second, replacement],
  ] as const) {
    assert.deepEqual(result.messages.slice(0, prefixLength), context.systemMessages);
    assert.deepEqual(
      result.messages.slice(prefixLength).map(({ role }) => role),
      ["system", "user"],
    );
    const guidance = result.messages[prefixLength]?.content;
    assert.equal(typeof guidance, "string");
    assert.ok(String(guidance).startsWith("\n\n"));
    assert.ok(String(guidance).endsWith(instruction.content));
    assert.equal(result.latestRealUserMessageIndex, prefixLength + 1);
    assert.deepEqual(
      result.recordedMessages.map(({ content }) => content),
      [...context.systemMessages.map(({ content }) => content), "task"],
    );
  }
  assert.equal(second.promptInstruction?.version, 2);
  assert.equal(apply("execution", null), "applied");
  const cleared = request(true);
  assert.deepEqual(cleared.messages.slice(0, prefixLength), context.systemMessages);
  assert.deepEqual(
    cleared.messages.slice(prefixLength).map(({ role }) => role),
    ["user"],
  );
  for (const result of [first, second, cleared]) {
    const prefix = result.messages
      .slice(0, prefixLength)
      .map(({ content }) => content)
      .join("\n");
    assert.equal(prefix.match(/Think and reason in English\./gu)?.length, 1);
    assert.match(prefix, /Simplified Chinese for all user-facing text/);
    assert.match(prefix, /TodoWrite checklist items/);
  }
});

test("project settings update the next matching request while preserving an admitted queue version", async () => {
  const state = createLoopState([createRuntimeUserEntry("task")]);
  const selection = {
    providerId: String(state.model.providerId),
    modelId: String(state.model.modelId),
  };
  const admitted = {
    planId: "review",
    promptId: "review-body",
    title: "Review",
    promptTitle: "Review",
    version: 1,
    content: "Admitted",
    selection,
  };
  state.promptInstruction = admitted;
  let policy: import("@lcode/shared").ProjectPromptPolicy = {
    enabled: true,
    instruction: { ...admitted, version: 2, content: "Already saved before this run" },
  };
  const runtime = {
    config: {
      readProjectPromptPolicy: async (active: typeof selection) => {
        assert.deepEqual(active, {
          providerId: state.model.providerId,
          modelId: state.model.modelId,
        });
        return policy;
      },
    },
  } as unknown as AgentRuntimeInternal;
  await refreshRunningPromptInstruction(runtime, state);
  await refreshRunningPromptInstruction(runtime, state);
  assert.equal(state.promptInstruction, admitted);
  const live = { ...admitted, version: 3, content: "Saved during this run" };
  policy = { enabled: true, instruction: live };
  await refreshRunningPromptInstruction(runtime, state);
  assert.equal(state.promptInstruction, live);
  policy = { enabled: false, instruction: { ...live, version: 4 } };
  await refreshRunningPromptInstruction(runtime, state);
  assert.equal(state.promptInstruction, live);
  const otherModel = { ...state.model, providerId: "other" as typeof state.model.providerId };
  const destination = {
    ...live,
    version: 4,
    selection: { ...selection, providerId: otherModel.providerId },
  };
  policy = { enabled: false, instruction: destination };
  state.model = otherModel;
  await refreshRunningPromptInstruction(runtime, state);
  assert.equal(state.promptInstruction, destination);
  policy = { enabled: false, instruction: null };
  await refreshRunningPromptInstruction(runtime, state);
  assert.equal(state.promptInstruction, destination);
  policy = { enabled: true, instruction: { ...destination, version: 5 } };
  await refreshRunningPromptInstruction(runtime, state);
  assert.equal(state.promptInstruction, policy.instruction);
  policy = { enabled: true, instruction: null };
  await refreshRunningPromptInstruction(runtime, state);
  assert.equal(state.promptInstruction, null);
});

test("a fork resolves the destination binding when its admitted input had no prompt", async () => {
  const input = createRuntimeUserEntry("task");
  const base = createLoopState([input]);
  const source = { providerId: TEST_MODEL.providerId, modelId: TEST_MODEL.modelId };
  const target = { ...source, providerId: "oauth-provider" as Model["providerId"] };
  const instruction = {
    planId: "review",
    promptId: "review",
    title: "Review",
    promptTitle: "Review",
    version: 1,
    content: "Check the changes.",
    selection: target,
  };
  let reads = 0;
  const runtime = {
    messageHistory: { setCacheMiss() {}, borrowReadOnlyRuntimeEntries: () => [input] },
    config: {
      taskType: "fork",
      subagents: { enabled: false },
      readProjectPromptPolicy: async (model: typeof target) => {
        assert.deepEqual(model, target);
        if (++reads === 1) throw new Error("temporary read failure");
        return { enabled: false, instruction };
      },
    },
  } as unknown as AgentRuntimeInternal;
  const state = createRegularTurnLoopState.call(runtime, {
    activeTurn: {
      kind: "regular",
      goalStateChangeReminderDeferralOpen: false,
      pendingInputs: [],
      steerable: true,
      traceContext: base.turnTraceContext,
      turnId: "fixture-turn" as TurnId,
    },
    admittedModel: TEST_MODEL,
    admittedOutputStyle: undefined,
    displayInput: "task",
    events: [],
    input: "task",
    options: {
      intent: {
        sourceCommandId: "fixture-input",
        queueItemId: "fixture-input",
        clientId: "fixture-client",
        kind: "sendText",
        modelSelection: source,
        admissionSeq: 1,
        admittedAt: 1,
        requestedDelivery: "queue",
        admittedDelivery: "queue",
      },
    },
    submissionModel: { ...TEST_MODEL, ...target },
    traceId: "fixture-trace" as TraceId,
    turnAbortSignal: base.turnAbortSignal,
    turnId: "fixture-turn" as TurnId,
    turnMachine: base.turnMachine,
    turnTraceContext: base.turnTraceContext,
    userMessageId: "fixture-user" as MessageId,
  });
  await refreshRunningPromptInstruction(runtime, state);
  assert.equal(reads, 1);
  assert.equal(state.promptInstruction, null);
  await refreshRunningPromptInstruction(runtime, state);
  const request = beginTurnModelRequest(runtime, state);
  assert.equal(request.promptInstruction, instruction);
  assert.ok(request.messages.some(({ content }) => String(content).includes(instruction.content)));
});

test("reactive compact filters captured and current recall entries before restoring the overlay", async () => {
  const canonical = createRuntimeUserEntry("canonical");
  const runtimeMode = systemReminderAttachmentEntry("runtime_mode", "runtime mode");
  const recall = systemReminderAttachmentEntry("memory_recall", "remembered fact");
  const compactSummary = createRuntimeUserEntry("reactive summary");
  const state = createLoopState([canonical, runtimeMode, recall]);
  const activeEntries = [canonical, runtimeMode, recall];
  let calls = 0;
  const runtime = {
    async reactiveCompactAfterContextExceeded(
      _error: unknown,
      _trace: TraceContext,
      _events: SessionEvent[],
      _signal: AbortSignal,
      context: {
        activeEntries?: readonly { metadata?: { source?: string } }[];
        turnRequestState: RegularTurnLoopState["turnRequestState"];
      },
    ) {
      calls += 1;
      assert.deepEqual(context.activeEntries, [canonical, runtimeMode]);
      assert.deepEqual(context.turnRequestState.entries, [canonical, runtimeMode]);
      context.turnRequestState.entries = [compactSummary];
      return "compacted" as const;
    },
  } as unknown as AgentRuntimeInternal;

  const outcome = await runReactiveCompactAttempt(runtime, state, {
    activeEntries,
    contextError: new Error("context exceeded"),
    modelStepIndex: 1,
    rapidRefillCount: 0,
  });

  assert.equal(outcome, "compacted");
  assert.equal(calls, 1);
  assert.deepEqual(state.turnRequestState.entries, [compactSummary, recall]);
  assert.equal(state.turnRequestState.entries[1], recall);
});

test("memory recall appends one turn-local overlay and never commits it to canonical history", async () => {
  let reads = 0;
  const fileSystem = createSingleMemoryFileSystem(() => {
    reads += 1;
  });
  const canonicalEntries = [createRuntimeUserEntry("canonical user query")];
  const runtime = {
    fileSystemPort: fileSystem,
    memoryRoot: "/memory",
  } as unknown as AgentRuntimeInternal;
  const firstTurn = createRecallState(canonicalEntries, "dark theme");

  await appendProjectMemoryRecallForTurn(runtime, firstTurn);
  await appendProjectMemoryRecallForTurn(runtime, firstTurn);

  assert.equal(firstTurn.memoryRecallAttempted, true);
  assert.equal(firstTurn.turnRequestState.entries.length, 2);
  assert.equal(firstTurn.turnRequestState.entries[1]?.metadata?.source, "memory_recall");
  assert.equal(reads, 1);
  assert.equal(canonicalEntries.length, 1);

  const secondTurn = createRecallState(canonicalEntries, "dark theme");
  await appendProjectMemoryRecallForTurn(runtime, secondTurn);
  assert.equal(secondTurn.turnRequestState.entries.length, 2);
  assert.equal(canonicalEntries.length, 1);
  assert.equal(reads, 2, "each turn revalidates content even when mtime is unchanged");
});

test("failed recall marks the attempt before I/O and is not retried in the same turn", async () => {
  let listAttempts = 0;
  let warningMetadata: Record<string, unknown> | undefined;
  const runtime = {
    fileSystemPort: {
      async listDirectory() {
        listAttempts += 1;
        throw new Error("scan failed");
      },
    } as unknown as FileSystemPort,
    logger: {
      debug() {},
      warn(_message: string, metadata: Record<string, unknown>) {
        warningMetadata = metadata;
      },
    },
    memoryRoot: "/memory",
  } as unknown as AgentRuntimeInternal;
  const state = createRecallState([createRuntimeUserEntry("canonical")], "memory query");

  await appendProjectMemoryRecallForTurn(runtime, state);
  await appendProjectMemoryRecallForTurn(runtime, state);

  assert.equal(state.memoryRecallAttempted, true);
  assert.equal(listAttempts, 1);
  assert.equal(state.turnRequestState.entries.length, 1);
  assert.equal(warningMetadata?.event, "memory.recall.incomplete");
  assert.equal(warningMetadata?.failedDirectories, 1);
  assert.equal("errorMessage" in (warningMetadata ?? {}), false);
  assert.doesNotMatch(JSON.stringify(warningMetadata), /scan failed/u);
});

const TEST_MODEL = {
  modelId: "memory-recall-model",
  options: {},
  properties: { supportsMidConversationSystem: true },
  providerId: "memory-recall-provider",
} as Model;

function createLoopState(
  entries: RegularTurnLoopState["turnRequestState"]["entries"],
): RegularTurnLoopState {
  let turnMachine = TurnMachineImpl.create(
    "session-memory-recall" as SessionId,
    1,
    "canonical real user",
    "trace-memory-recall" as TraceId,
    "turn-memory-recall" as TurnId,
  );
  turnMachine = new TurnMachineImpl(turnMachine.start());
  return {
    events: [],
    historyRoundCount: 0,
    input: "canonical real user",
    memoryRecallAttempted: true,
    model: TEST_MODEL,
    modelStepCount: 0,
    toolCallCount: 0,
    turnAbortSignal: new AbortController().signal,
    turnMachine,
    turnRequestState: { entries, outputTokenContinuationCount: 0 },
    turnTraceContext: {} as TraceContext,
  } as RegularTurnLoopState;
}

function createRecallState(
  entries: RegularTurnLoopState["turnRequestState"]["entries"],
  query: string,
): RegularTurnLoopState {
  return {
    memoryRecallAttempted: false,
    turnRecallQuery: query,
    modelStepCount: 0,
    turnAbortSignal: new AbortController().signal,
    turnRequestState: { entries: [...entries], outputTokenContinuationCount: 0 },
    turnTraceContext: {} as TraceContext,
    userMessageId: "msg_user" as MessageId,
  } as RegularTurnLoopState;
}

function createSingleMemoryFileSystem(onRead: () => void): FileSystemPort {
  return {
    async listDirectory(request: { path: string }) {
      return {
        durationMs: 0,
        entries: [{ kind: "file" as const, name: "preference.md", path: "/memory/preference.md" }],
        numEntries: 1,
        path: request.path,
      };
    },
    async readTextFile(request: { path: string }) {
      onRead();
      const content = "The user prefers a dark theme.";
      return {
        bytesRead: content.length,
        content,
        encoding: "utf8" as const,
        path: request.path,
        sizeBytes: content.length,
        truncated: false,
      };
    },
    async stat(request: { path: string }) {
      return { kind: "file" as const, mtimeMs: 1, path: request.path, sizeBytes: 32 };
    },
  } as unknown as FileSystemPort;
}

test("automatic policy recovers a save after the first policy lookup failed", async () => {
  const state = createLoopState([createRuntimeUserEntry("fixture")]);
  const selection = { providerId: state.model.providerId, modelId: state.model.modelId };
  const initial = {
    selection,
    planId: "plan",
    promptId: "prompt",
    title: "plan",
    promptTitle: "prompt",
    content: "one",
    version: 1,
  };
  state.promptInstruction = initial;
  let attempts = 0;
  const runtime = {
    config: {
      readProjectPromptPolicy: async () => {
        if (++attempts === 1) throw Error("temporarily unavailable");
        return { enabled: true, instruction: { ...initial, version: 2, content: "two" } };
      },
    },
  } as unknown as AgentRuntimeInternal;
  await refreshRunningPromptInstruction(runtime, state);
  assert.equal(state.promptInstruction?.version, 1);
  await refreshRunningPromptInstruction(runtime, state);
  assert.equal(state.promptInstruction?.version, 2);
});

test("changed visible memory and personal instructions invalidate only the old usage baseline", async () => {
  const { buildProviderRequestMessages } = await import("../helpers/provider-request-messages.js");
  const { estimateCurrentModelInputTokens } = await import("./compact.js");
  const ctx = (text: string) => systemReminderAttachmentEntry("context_prefix", text);
  const old = buildProviderRequestMessages({
    entries: [ctx("old"), createRuntimeUserEntry("one")],
  });
  const usage = {
    message: { role: "assistant" as const, content: "done" },
    tokens: { input: 300, output: 3, reasoning: 0, cache: { read: 0, write: 0 } },
    archiveUsageSignature: old.archiveUsageSignature,
  };
  const estimate = (prefix: string) => {
    const p = buildProviderRequestMessages({
      entries: [ctx(prefix), createRuntimeUserEntry("one"), usage, createRuntimeUserEntry("two")],
    });
    return estimateCurrentModelInputTokens(p.messages, p.sourceEntries);
  };
  assert.ok(estimate("old") < 400);
  assert.ok(estimate("changed".repeat(2400)) > 3000);
});
