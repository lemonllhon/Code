import assert from "node:assert/strict";
import test from "node:test";
import {
  ModelErrorCode,
  ModelFailureReason,
  ModelProtocolError,
  getCurrentModelInvocationContext,
  runWithModelInvocationContext,
  type Model,
  type ModelSelection,
  type TraceContext,
} from "@lcode/contracts";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  activateExecutionFailoverAtSafeBoundary,
  classifyExecutionFailoverFailure,
  executionModelSelectionIdentity,
} from "./model-failover-router.js";
import type {
  ExecutionFailoverPolicyPort,
  ExecutionFailoverPolicyTarget,
} from "./model-failover-policy.js";
import {
  createRefreshRuntimeHeadersBeforeModelAttempt,
  hasTrailingCompactedToolResults,
  shouldAllowDetachedToolContinuation,
} from "./model-runtime-headers.js";
import { createTurnModel } from "./turn-model.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";

const traceContext = {} as TraceContext;
const selectionA: ModelSelection = { providerId: "provider-a", modelId: "model-a" };
const selectionB: ModelSelection = { providerId: "provider-b", modelId: "model-b" };

function createModel(selection: ModelSelection): Model {
  return {
    providerId: selection.providerId,
    modelId: selection.modelId,
    options: {},
    properties: {
      contextWindow: 128_000,
      inputFormat: {
        supportsAudio: true,
        supportsImage: true,
        supportsPdf: true,
        supportsText: true,
        supportsVideo: true,
      },
      outputFormat: { supportsText: true },
      requiresMfjsToolSchema: false,
      supportsJsonSchemaOutput: true,
      supportsMidConversationSystem: true,
      supportsNativeWebSearch: false,
      supportsToolCall: true,
    },
  } as Model;
}

test("runtime-header auth failure is classified and can activate the selected provider", async () => {
  const modelA = createModel(selectionA);
  const modelB = createModel(selectionB);
  const refresh = createRefreshRuntimeHeadersBeforeModelAttempt(
    {
      providerRuntimeHeadersPort: {
        refreshBeforeModelRequest: async () => ({ headersApplied: false }),
      },
      sessionId: "session-a",
    } as unknown as AgentRuntimeInternal,
    { model: modelA, traceContext },
  );
  assert.ok(refresh);

  let authError: unknown;
  try {
    await refresh({ attempt: 1 });
  } catch (error) {
    authError = error;
  }
  assert.ok(authError instanceof ModelProtocolError);
  assert.equal(authError.code, ModelErrorCode.ModelRequestAuthMissing);
  assert.equal(authError.context?.reason, ModelFailureReason.AuthFailed);
  const reasonCode = classifyExecutionFailoverFailure(authError);
  assert.equal(reasonCode, "provider.authentication_failed");

  const target: ExecutionFailoverPolicyTarget = {
    id: "foreground-a",
    kind: "foregroundExecution",
    modelSelection: selectionB,
    revision: 1,
    sourceCommandId: "command-a",
    status: "waitingSafeBoundary",
  };
  const policy = {
    async activate(input: Parameters<ExecutionFailoverPolicyPort["activate"]>[0]) {
      await input.prepare();
      input.commit();
      return true;
    },
    resolve: () => target,
    settle: async () => undefined,
  } as ExecutionFailoverPolicyPort;
  const runtime = {
    activeForegroundExecution: undefined,
    config: { taskType: "interactive" },
    contextBuilder: null,
    contextInitialized: false,
    executionFailoverPolicyPort: policy,
    executionFailoverScope: { foregroundExecutionId: "foreground-a" },
    executionFailoverScopeLifetime: "turn",
    failoverModelFactory: () => modelB,
  } as unknown as AgentRuntimeInternal;
  const state = {
    executionFailoverTransitionCount: 0,
    executionFailoverUnsafePolicies: new Set<string>(),
    executionFailoverVisitedModels: new Set([executionModelSelectionIdentity(selectionA)]),
    model: modelA,
    turnAbortSignal: new AbortController().signal,
    turnRequestState: { entries: [], outputTokenContinuationCount: 0 },
    turnTraceContext: traceContext,
  } as RegularTurnLoopState;

  assert.equal(
    await activateExecutionFailoverAtSafeBoundary(runtime, state, { reasonCode }),
    "activated",
  );
  assert.equal(state.model.providerId, selectionB.providerId);
  assert.equal(state.model.modelId, selectionB.modelId);
});

test("cancel, timeout, and unrelated local failures are not authentication failovers", () => {
  const cancellation = new Error("cancelled");
  const controller = new AbortController();
  controller.abort(cancellation);
  assert.equal(classifyExecutionFailoverFailure(cancellation, controller.signal), undefined);
  assert.equal(
    classifyExecutionFailoverFailure(
      new ModelProtocolError(ModelErrorCode.ModelRequestTimeout, "runtime header timeout"),
    ),
    undefined,
  );
  assert.equal(classifyExecutionFailoverFailure(new Error("local validation failed")), undefined);
});

test("hasTrailingCompactedToolResults only allows compacted preserved_tail trailing tool batches", () => {
  const preservedToolEntry: RuntimeMessageEntry = {
    message: { role: "tool", toolCallId: "toolu_1", toolName: "TodoWrite", content: "ok" },
    metadata: { source: "legacy_synthetic", compactProvenance: "preserved_tail" },
  };
  const liveToolEntry: RuntimeMessageEntry = {
    message: { role: "tool", toolCallId: "toolu_2", toolName: "Read", content: "file" },
  };
  const reminderEntry: RuntimeMessageEntry = {
    message: { role: "user", content: "<system-reminder>reminder</system-reminder>" },
    metadata: { source: "legacy_synthetic" },
  };
  const summaryEntry: RuntimeMessageEntry = {
    message: { role: "user", content: "compacted summary" },
    metadata: { source: "legacy_synthetic", compactProvenance: "summary" },
  };
  const assistantEntry: RuntimeMessageEntry = {
    message: { role: "assistant", content: "calling tool" },
    metadata: { source: "legacy_synthetic", compactProvenance: "preserved_tail" },
  };

  // 1. 压缩保留尾部直接以 tool 结束，或紧跟提醒/用户消息：允许独立重建。
  assert.equal(
    hasTrailingCompactedToolResults(
      [summaryEntry.message, assistantEntry.message, preservedToolEntry.message],
      [summaryEntry, assistantEntry, preservedToolEntry],
    ),
    true,
  );
  assert.equal(
    hasTrailingCompactedToolResults(
      [
        summaryEntry.message,
        assistantEntry.message,
        preservedToolEntry.message,
        reminderEntry.message,
      ],
      [summaryEntry, assistantEntry, preservedToolEntry, reminderEntry],
    ),
    true,
  );

  // 2. 普通实时工具结果（无 preserved_tail 标记）不允许绕过 409。
  assert.equal(
    hasTrailingCompactedToolResults(
      [assistantEntry.message, liveToolEntry.message, reminderEntry.message],
      [assistantEntry, liveToolEntry, reminderEntry],
    ),
    false,
  );

  // 3. 混合 preserved_tail 与实时工具结果不允许放行。
  assert.equal(
    hasTrailingCompactedToolResults(
      [assistantEntry.message, preservedToolEntry.message, liveToolEntry.message],
      [assistantEntry, preservedToolEntry, liveToolEntry],
    ),
    false,
  );

  // 4. 压缩后已进入下一轮 assistant 响应，不再匹配旧 preserved_tail。
  assert.equal(
    hasTrailingCompactedToolResults(
      [
        summaryEntry.message,
        assistantEntry.message,
        preservedToolEntry.message,
        { role: "assistant", content: "done" },
      ],
      [
        summaryEntry,
        assistantEntry,
        preservedToolEntry,
        { message: { role: "assistant", content: "done" } },
      ],
    ),
    false,
  );
});

test("shouldAllowDetachedToolContinuation allows recovery, retries, turn entry, trailing real user, and model handover without relaxing live attempt=1", async () => {
  const modelNeon = createModel({ providerId: "oauth:antigravity-cli", modelId: "gemini-4-neon" });
  const assistantSameModel: RuntimeMessageEntry = {
    message: {
      role: "assistant",
      content: "",
      providerId: "oauth:antigravity-cli",
      modelId: "gemini-4-neon",
      toolCalls: [{ id: "toolu_1", name: "Bash", input: { command: "echo hi" } }],
    },
  };
  const assistantOtherModel: RuntimeMessageEntry = {
    message: {
      role: "assistant",
      content: "",
      providerId: "anthropic",
      modelId: "claude-opus-4-6",
      toolCalls: [{ id: "toolu_1", name: "Bash", input: { command: "echo hi" } }],
    },
  };
  const liveToolEntry: RuntimeMessageEntry = {
    message: { role: "tool", toolCallId: "toolu_1", toolName: "Bash", content: "hi" },
  };
  const reminderEntry: RuntimeMessageEntry = {
    message: { role: "user", content: "<system-reminder>reminder</system-reminder>" },
    metadata: { source: "legacy_synthetic" },
  };
  const realUserEntry: RuntimeMessageEntry = {
    message: { role: "user", content: "please continue with another question" },
    metadata: { source: "real_user" },
  };

  // 1. 实时工具续接首发（同模型、仅跟合成提醒、非压缩尾部）保持严格 409 门禁。
  assert.equal(
    shouldAllowDetachedToolContinuation({
      attempt: 1,
      isTurnEntryStep: false,
      latestRealUserMessageIndex: 0,
      messages: [
        { role: "user", content: "initial" },
        assistantSameModel.message,
        liveToolEntry.message,
        reminderEntry.message,
      ],
      model: modelNeon,
      sourceEntries: [realUserEntry, assistantSameModel, liveToolEntry, reminderEntry],
      streamRecovery: false,
    }),
    false,
  );

  // 2. 普通非工具请求即便处于 streamRecovery / attempt>1 / isTurnEntryStep 也不输出 allowDetachedToolContinuation。
  assert.equal(
    shouldAllowDetachedToolContinuation({
      attempt: 2,
      isTurnEntryStep: true,
      latestRealUserMessageIndex: 1,
      messages: [
        { role: "assistant", content: "done" },
        { role: "user", content: "hello" },
      ],
      model: modelNeon,
      streamRecovery: true,
    }),
    false,
  );

  // 3. Core streamRecovery（如 agy 输出超时后丢弃半截思考重发）允许无租约重建。
  assert.equal(
    shouldAllowDetachedToolContinuation({
      attempt: 1,
      isTurnEntryStep: false,
      messages: [assistantSameModel.message, liveToolEntry.message],
      model: modelNeon,
      sourceEntries: [assistantSameModel, liveToolEntry],
      streamRecovery: true,
    }),
    true,
  );

  // 4. Adapter 同请求重试（attempt > 1）允许无租约重建，但 attempt = 1 仍为 false。
  const seenAttempts: Array<{ attempt: number; allowDetached?: boolean }> = [];
  const refresh = createRefreshRuntimeHeadersBeforeModelAttempt(
    {
      providerRuntimeHeadersPort: {
        refreshBeforeModelRequest: async (input: { allowDetachedToolContinuation?: boolean }) => {
          seenAttempts.push({
            attempt: seenAttempts.length + 1,
            allowDetached: input.allowDetachedToolContinuation,
          });
          return { headersApplied: true, requestAuth: { apiKey: "synthetic" } };
        },
      },
      sessionId: "session-a",
    } as unknown as AgentRuntimeInternal,
    {
      allowDetachedToolContinuation: (attempt) =>
        shouldAllowDetachedToolContinuation({
          attempt,
          isTurnEntryStep: false,
          messages: [assistantSameModel.message, liveToolEntry.message],
          model: modelNeon,
          sourceEntries: [assistantSameModel, liveToolEntry],
          streamRecovery: false,
        }),
      model: modelNeon,
      traceContext,
    },
  );
  assert.ok(refresh);
  await refresh({ attempt: 1 });
  await refresh({ attempt: 2 });
  assert.deepEqual(seenAttempts, [
    { attempt: 1, allowDetached: undefined },
    { attempt: 2, allowDetached: true },
  ]);

  // 5. 新 Turn 入口步骤（modelStepCount === 0）携带上一轮遗留 tool_result 时允许重建。
  assert.equal(
    shouldAllowDetachedToolContinuation({
      attempt: 1,
      isTurnEntryStep: true,
      messages: [assistantSameModel.message, liveToolEntry.message, realUserEntry.message],
      model: modelNeon,
      sourceEntries: [assistantSameModel, liveToolEntry, realUserEntry],
    }),
    true,
  );

  // 6. 工具结果后跟有真实用户输入（latestRealUserMessageIndex > lastToolIndex）允许重建。
  assert.equal(
    shouldAllowDetachedToolContinuation({
      attempt: 1,
      isTurnEntryStep: false,
      latestRealUserMessageIndex: 2,
      messages: [assistantSameModel.message, liveToolEntry.message, realUserEntry.message],
      model: modelNeon,
      sourceEntries: [assistantSameModel, liveToolEntry, realUserEntry],
    }),
    true,
  );

  // 7. 跨模型/跨供应商交接（如 failover 或中途切模型切入 antigravity-cli）允许重建。
  assert.equal(
    shouldAllowDetachedToolContinuation({
      attempt: 1,
      isTurnEntryStep: false,
      messages: [assistantOtherModel.message, liveToolEntry.message],
      model: modelNeon,
      sourceEntries: [assistantOtherModel, liveToolEntry],
    }),
    true,
  );
});

test("createTurnModel preserves explicit outer refresh hook and isolates tool-internal model calls by lane", async () => {
  const seen: Array<{
    sessionScopeLane?: string;
    allowDetachedToolContinuation?: boolean;
  }> = [];
  const rawModel = {
    ...createModel(selectionA),
    displayName: "Model A",
    optionSpecs: {
      maxOutputTokens: { max: 4096 },
      reasoningLevel: { values: [] },
    },
    bind: () => rawModel,
    generateText: async () => {
      const current = getCurrentModelInvocationContext();
      assert.ok(current?.refreshRuntimeHeadersBeforeAttempt);
      await current.refreshRuntimeHeadersBeforeAttempt({ attempt: 1 });
      return { text: "ok", finishReason: "stop", usage: {} };
    },
    streamText: async function* () {},
  } as unknown as Model;

  const runtime = {
    branchGeneration: 1,
    config: { taskType: "interactive" },
    getSessionModelSelection: () => selectionA,
    modelFactory: () => rawModel,
    providerRuntimeHeadersPort: {
      refreshBeforeModelRequest: async (input: {
        sessionScopeLane?: string;
        allowDetachedToolContinuation?: boolean;
      }) => {
        seen.push({
          sessionScopeLane: input.sessionScopeLane,
          allowDetachedToolContinuation: input.allowDetachedToolContinuation,
        });
        return { headersApplied: true, requestAuth: { apiKey: "synthetic" } };
      },
    },
    rootTraceContext: traceContext,
    sessionId: "session-a",
    workspaceRoot: "/workspace",
  } as unknown as AgentRuntimeInternal;

  const turnModel = createTurnModel(runtime);

  // 1. 外层显式传入 compact 刷新器时，createTurnModel 不得覆写掉 sessionScopeLane。
  await runWithModelInvocationContext(
    {
      modelCall: { operation: "context_compaction" },
      refreshRuntimeHeadersBeforeAttempt: createRefreshRuntimeHeadersBeforeModelAttempt(runtime, {
        model: turnModel,
        sessionScopeLane: "compact",
        traceContext,
      }),
      traceContext,
    },
    () => turnModel.generateText({ messages: [] }),
  );

  // 2. 外层显式传入压缩后主对话刷新器时，保留 allowDetachedToolContinuation=true。
  await runWithModelInvocationContext(
    {
      modelCall: { operation: "agent_step" },
      refreshRuntimeHeadersBeforeAttempt: createRefreshRuntimeHeadersBeforeModelAttempt(runtime, {
        allowDetachedToolContinuation: true,
        model: turnModel,
        traceContext,
      }),
      traceContext,
    },
    () => turnModel.generateText({ messages: [] }),
  );

  // 3. 工具内部调用（如 WebFetch、MemoryReview）未传外层刷新器时，自动按 operation/querySource 隔离。
  await runWithModelInvocationContext(
    {
      modelCall: { operation: "web_fetch_processing" },
      traceContext,
    },
    () => turnModel.generateText({ messages: [] }),
  );
  await runWithModelInvocationContext(
    {
      metadata: { querySource: "memory_review" },
      modelCall: { operation: "tool_internal_model_call" },
      traceContext,
    },
    () => turnModel.generateText({ messages: [] }),
  );

  assert.deepEqual(seen, [
    { sessionScopeLane: "compact", allowDetachedToolContinuation: undefined },
    { sessionScopeLane: undefined, allowDetachedToolContinuation: true },
    { sessionScopeLane: "web_fetch_processing", allowDetachedToolContinuation: undefined },
    { sessionScopeLane: "memory_review", allowDetachedToolContinuation: undefined },
  ]);
});
