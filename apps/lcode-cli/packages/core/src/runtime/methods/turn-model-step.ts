import { beginLocalTurnPreparation } from "@lcode/contracts";
import {
  SessionEventType,
  createChildTraceContext,
  createMessageId,
  createPartId,
} from "../deps.js";
import type { MessageId, ModelNetworkStatusEvent } from "../deps.js";
import { throwIfTurnAborted, isTurnCancellationError } from "../helpers/index.js";
import type {
  RunModelTextRequestOptions,
  RuntimeModelStreamSnapshot,
  RuntimeModelTextResult,
} from "../types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { captureAssistantPersistenceAnchor } from "./turn-stop.js";
import { createStreamingToolCoordinator } from "./streaming-tool-coordinator.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { querySourceForTask } from "./turn-model-step-usage.js";
import { estimateCurrentModelInputTokens } from "./compact.js";
import { yieldPendingBackgroundCompactOnForegroundContention } from "./compact-background.js";
import {
  resolveModelStepMaxOutputTokens,
  resolveNormalRequestMaxOutputTokens,
} from "./model-token-limits.js";
import { shouldYieldRetryToExecutionFailover } from "./model-failover-router.js";
import { resolveTurnModelToolChoice } from "./turn-budget-wrapup.js";
import type {
  ModelStepExecution,
  ModelStepOptions,
  ModelStepResult,
} from "./turn-model-step-types.js";
import {
  consumePendingModelRetryContinuation,
  createModelRetryRequestIdentity,
} from "./turn-model-step-failover.js";
import { recoverFailedModelStep } from "./turn-model-step-failure.js";
import { commitModelStepResult } from "./turn-model-step-result.js";
import { createModelSwitchRequest } from "./model-switch-request.js";
import { createModelWaitPreparation } from "./model-wait-preparation.js";
import { prepareTurnWaitFiles } from "../helpers/turn-wait-files.js";
import { collectTurnWaitFacts } from "./turn-wait-facts.js";
export {
  closeFailedModelStepAndActivateFailover,
  closeRetryYieldRecoveryStepIfNeeded,
  retainRetryYieldContinuation,
  consumePendingModelRetryContinuation,
  createModelRetryRequestIdentity,
} from "./turn-model-step-failover.js";
export { runReactiveCompactAttempt } from "./turn-model-step-compact.js";

export async function runModelBackedTurnStep(
  this: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  options: ModelStepOptions,
): Promise<ModelStepResult> {
  const assistantMessageId = createMessageId();
  const stepTelemetry = this.agentTelemetry.step({
    stepId: assistantMessageId,
    stepIndex: state.modelStepCount,
  });
  return stepTelemetry.run(async () => {
    try {
      const result = await runModelBackedTurnStepImpl.call(
        this,
        state,
        options,
        assistantMessageId,
      );
      stepTelemetry.finishCompleted(
        result === "output_continuation"
          ? "model_completed"
          : result === "continue"
            ? "tool_requested"
            : "turn_completed",
      );
      return result;
    } catch (error) {
      if (isTurnCancellationError(error, state.turnAbortSignal)) {
        stepTelemetry.finishCancelled("abort_signal");
      } else {
        stepTelemetry.finishFailed("unhandled", "unknown", error);
      }
      throw error;
    }
  });
}

export async function persistTurnModelRequestEvent(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  input: {
    model: RegularTurnLoopState["model"];
    modelTraceContext: RegularTurnLoopState["turnTraceContext"];
    querySource: string;
    recordedMessages: RunModelTextRequestOptions["messages"];
    promptInstruction?: import("@lcode/shared").PromptRunInstruction | null;
    directoryInstructions?: import("@lcode/shared").AppliedDirectoryInstruction[];
    memoryRecallItems?: import("@lcode/shared/lcode-protocol-v4").MemoryRecallItem[];
    toolCount: number;
  },
): Promise<void> {
  const modelRequestEvent = runtime.createEvent(
    SessionEventType.ModelRequest,
    {
      // 自动续写与 memory recall 正文都只属于 live request，持久化只接受脱敏后的元信息投影。
      messages: input.recordedMessages,
      ...(input.promptInstruction !== undefined
        ? { promptInstruction: input.promptInstruction }
        : {}),
      ...(input.directoryInstructions?.length
        ? { directoryInstructions: input.directoryInstructions }
        : {}),
      ...(input.memoryRecallItems?.length ? { memoryRecallItems: input.memoryRecallItems } : {}),
      providerId: String(input.model.providerId),
      modelId: String(input.model.modelId),
      querySource: input.querySource,
      toolCount: input.toolCount,
      iteration: state.toolCallCount === 0 ? 0 : Math.ceil(state.toolCallCount / 10),
    },
    input.modelTraceContext,
  );
  await runtime.appendEvent(modelRequestEvent, input.modelTraceContext);
  state.events.push(modelRequestEvent);
}

async function runModelBackedTurnStepImpl(
  this: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  options: ModelStepOptions,
  assistantMessageId: MessageId,
): Promise<ModelStepResult> {
  const model = state.model;
  const modelStepIndex = state.modelStepCount;
  const modelStartedAt = Date.now();
  const assistantCreatedAt = modelStartedAt;
  const assistantPersistenceAnchor = captureAssistantPersistenceAnchor(this);
  const querySource = querySourceForTask(this.config.taskType);
  const executionModelSelection = { providerId: model.providerId, modelId: model.modelId };
  // 请求预算由 Agent 执行链显式决定。普通 Turn 选择打满模型声明的上限，
  // ModelFactory 不再把该请求参数伪装成长期 ModelSelection/Active Model 状态。
  const executionMaxOutputTokens = model.optionSpecs.maxOutputTokens.max;
  const executionContextWindow = model.properties.contextWindow;
  const baselineMaxOutputTokens = resolveNormalRequestMaxOutputTokens({
    modelMaxOutputTokens: executionMaxOutputTokens,
  });
  const requestMaxOutputTokens = resolveModelStepMaxOutputTokens({
    baselineMaxOutputTokens,
    contextWindow: executionContextWindow,
    estimatedCurrentUsage: estimateCurrentModelInputTokens(options.messages, options.sourceEntries),
    modelContextBudgetStrategy: this.config.modelContextBudgetStrategy,
  });
  let retryRequestIdentity: string | undefined;
  const getRetryRequestIdentity = (): string =>
    (retryRequestIdentity ??= createModelRetryRequestIdentity({
      maxOutputTokens: requestMaxOutputTokens,
      messages: options.messages,
      model,
      tools: options.tools,
    }));
  // 正常请求不序列化/哈希长上下文；只有待消费 continuation 或真实 yield claim 才计算。
  const retryAttemptOffset = state.pendingModelRetryContinuation
    ? consumePendingModelRetryContinuation(state, {
        model,
        requestIdentity: getRetryRequestIdentity(),
      })
    : undefined;
  const modelTraceContext = createChildTraceContext(state.turnTraceContext, {
    attributes: {
      providerId: String(model.providerId),
      modelId: String(model.modelId),
      iteration: state.toolCallCount === 0 ? 0 : Math.ceil(state.toolCallCount / 10),
      querySource,
    },
  });

  this.logModelRequestSteeringContext({
    activeTurn: state.activeTurn,
    drained: options.drainedSteerForNextRequest,
    messages: options.messages,
    modelStepCount: state.modelStepCount,
    traceContext: modelTraceContext,
  });
  const finishPersistence = beginLocalTurnPreparation(modelTraceContext, "persistence");
  await this.persistAssistantMessage(
    assistantMessageId,
    state.currentUserMessageId,
    assistantCreatedAt,
    undefined,
    modelTraceContext,
    model,
  );
  const stepMemoryRecallItems =
    !state.memoryRecallItemsPublished && state.memoryRecallItems?.length
      ? state.memoryRecallItems
      : undefined;
  await this.persistPart(
    {
      id: createPartId(),
      sessionID: this.sessionId,
      messageID: assistantMessageId,
      type: "step-start",
      ...(options.directoryRules?.snapshots.length
        ? { directoryInstructionSnapshots: options.directoryRules.snapshots }
        : {}),
      ...(stepMemoryRecallItems ? { memoryRecallItems: stepMemoryRecallItems } : {}),
      ...(options.promptInstruction !== undefined
        ? {
            promptRequest: {
              instruction: options.promptInstruction,
              providerId: String(model.providerId),
              modelId: String(model.modelId),
            },
          }
        : {}),
    },
    modelTraceContext,
  );

  await persistTurnModelRequestEvent(this, state, {
    model,
    modelTraceContext,
    querySource,
    recordedMessages: options.recordedMessages,
    promptInstruction: options.promptInstruction,
    directoryInstructions: options.directoryRules?.sources,
    ...(stepMemoryRecallItems ? { memoryRecallItems: stepMemoryRecallItems } : {}),
    toolCount: options.tools.length,
  });
  if (stepMemoryRecallItems) {
    state.memoryRecallItemsPublished = true;
  }
  finishPersistence();
  const streamingToolCoordinator = createStreamingToolCoordinator(this, state, {
    assistantMessageId,
    model,
    traceContext: modelTraceContext,
  });
  const networkEventStartIndex = state.events.length;
  let latestStreamSnapshot: RuntimeModelStreamSnapshot = { reasoning: [], text: "" };
  const streamRecoveryRequest = state.pendingStreamRecoveryRequest;
  state.pendingStreamRecoveryRequest = undefined;
  // 仅消费紧邻上一次已完成工具批次的耗时，避免影响后续新的短耗时工具步。
  const precedingToolBatchDurationMs = state.lastToolBatchDurationMs;
  state.lastToolBatchDurationMs = undefined;
  let latestModelRequestId: string | undefined;
  let latestFailedModelRequestId: string | undefined;
  const recordModelNetworkStatus = (event: ModelNetworkStatusEvent): void => {
    if (event.type === "model_request_started") {
      latestModelRequestId = event.requestId;
      return;
    }
    if (event.type === "model_stream_stalled" || event.type === "model_request_failed") {
      latestFailedModelRequestId = event.requestId;
      if (event.type === "model_request_failed") {
        yieldPendingBackgroundCompactOnForegroundContention(this, event);
      }
    }
  };

  const execution: ModelStepExecution = {
    assistantCreatedAt,
    assistantMessageId,
    assistantPersistenceAnchor,
    executionContextWindow,
    executionModelSelection,
    getRetryRequestIdentity,
    model,
    modelStartedAt,
    modelStepIndex,
    modelTraceContext,
    networkEventStartIndex,
    querySource,
    streamingToolCoordinator,
  };
  let result: RuntimeModelTextResult;
  const switchRequest = createModelSwitchRequest(this, state);
  const changes = this.currentTurnFileChanges;
  const branch = state.turnRequestState.branchGeneration;
  const isCurrent = () =>
    this.branchGeneration === branch && this.currentTurnFileChanges === changes;
  const waitPreparation =
    querySource === "main_turn" && !state.imageGeneration
      ? createModelWaitPreparation({
          signal: switchRequest.signal,
          prepare: async (signal) => {
            if (!isCurrent()) return {};
            const facts = collectTurnWaitFacts(state);
            if (!changes.size && !state.waitReadPaths?.length) return facts;
            const files = await prepareTurnWaitFiles(this, signal, state.waitReadPaths);
            return { ...facts, ...files };
          },
          publish: async (requestId, work) => {
            // 仅用原事件通道投递瞬态事实。不能把统计加入模型消息、重放原工具或另建队列。
            if (!isCurrent()) return;
            const event = this.createEvent(
              SessionEventType.ModelWaitPrepared,
              { requestId, work },
              modelTraceContext,
            );
            await this.appendEvent(event, modelTraceContext);
          },
          onFailure: () =>
            this.logger?.debug("Model wait preparation skipped", {
              event: "model.wait.preparation_skipped",
              module: "core.runtime",
            }),
        })
      : undefined;
  try {
    switchRequest.signal.throwIfAborted();
    const imageGenerationPrompt =
      querySource === "main_turn" && modelStepIndex === 0 && state.imageGeneration?.model === model
        ? state.imageGeneration.prompt
        : undefined;
    // 本轮生图意图只交付一次，流恢复不能重复发出可能已计费的请求。
    if (imageGenerationPrompt) state.imageGeneration = undefined;
    execution.preventMarkupRetry = Boolean(imageGenerationPrompt || streamRecoveryRequest);
    const allowStopContinuation =
      (querySource === "main_turn" || querySource === "subagent") &&
      !imageGenerationPrompt &&
      !streamRecoveryRequest &&
      !state.maxTurnsWrapUpActive &&
      !state.automationCreateLimitReached;
    result = await this.runModelTextRequest({
      abortSignal: switchRequest.signal,
      // 只有能在原任务内消费续写的正常步骤接管，生图、终止步和流恢复不叠加尝试。
      allowReasoningOnlyContinuation: allowStopContinuation,
      allowBlankStopContinuation: allowStopContinuation,
      emptyStopContinuation: state.turnRequestState.emptyStopContinuation ? true : undefined,
      imageGenerationPrompt,
      assistantMessageId,
      events: state.events,
      isTurnEntryStep: modelStepIndex === 0,
      ...(precedingToolBatchDurationMs !== undefined ? { precedingToolBatchDurationMs } : {}),
      maxOutputTokens: requestMaxOutputTokens,
      ...(state.maxRetainedHistoricalMedia !== undefined
        ? { maxRetainedHistoricalMedia: state.maxRetainedHistoricalMedia }
        : {}),
      latestRealUserMessageIndex: options.latestRealUserMessageIndex,
      messages: options.messages,
      sourceEntries: options.sourceEntries,
      model,
      requestDependencies: state.modelRequestDependencies,
      retryAttemptOffset,
      shouldYieldRetryToFailover: (input) =>
        shouldYieldRetryToExecutionFailover(
          this,
          state,
          model,
          input,
          options.sourceEntries,
          state.modelRequestDependencies,
        ),
      onStreamSnapshot: (snapshot) => {
        latestStreamSnapshot = snapshot;
      },
      onModelNetworkStatus: recordModelNetworkStatus,
      waitPreparation,
      onProviderMediaCount: (count) => {
        execution.requestMediaCount = count;
      },
      onStreamReasoningDelta: (text) => streamingToolCoordinator.recordReasoningDelta(text),
      onStreamOutputDiscarded: streamingToolCoordinator.recordDiscardedOutput,
      onStreamTextDelta: (text) => streamingToolCoordinator.recordTextDelta(text),
      onStreamToolCall: (toolCall) => streamingToolCoordinator.accept(toolCall),
      deferTextEvents: options.checklistOnly,
      suppressRawToolMarkupLead: true,
      suppressToolCallEvents:
        state.maxTurnsWrapUpActive === true || state.automationCreateLimitReached === true,
      streamRecovery: streamRecoveryRequest,
      tools: options.tools,
      toolChoice: resolveTurnModelToolChoice(state, options.tools),
      traceContext: modelTraceContext,
    });
    throwIfTurnAborted(state.turnAbortSignal);
    // provider 若在 abort 后仍返回结果，也必须消费已接受的切换，不能把旧结果当作 Turn 完成。
    switchRequest.signal.throwIfAborted();
  } catch (error) {
    // 先解除旧 step 观察，恢复和工具收尾不能被后续选择借旧请求 controller 再次取消。
    waitPreparation?.cancel();
    switchRequest.close();
    return await recoverFailedModelStep.call(this, state, options, execution, {
      error,
      userRequestedSwitch: switchRequest.interrupted,
      latestStreamSnapshot,
      failedRequestId: latestFailedModelRequestId ?? latestModelRequestId,
    });
  } finally {
    waitPreparation?.cancel();
    switchRequest.close();
  }

  return await commitModelStepResult.call(this, state, options, execution, {
    ...result,
    archiveUsageSignature: options.archiveUsageSignature,
  });
}
