import {
  CoreErrorType,
  SessionEventType,
  createModelUsageSummaryFromEvents,
  traceContextToLogContext,
  TurnMachineImpl,
} from "../deps.js";
import type { HookRunResult, MessageId, SessionEvent, SessionGoal } from "../deps.js";
import { createTurnFailureError, appendTurnOutcomeEvent } from "../helpers/index.js";
import type { ActiveTurnSteeringState, ExecuteTurnOptions, TurnResult } from "../types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { type RegularTurnLoopState } from "./turn-loop-state.js";
import { recordTurnUsageFact } from "./usage-observability.js";
import { cleanupTurnBackgroundBash } from "./background.js";
import { recordMemoryEffectTurn } from "./memory-effect-observation.js";
import { captureLiveTurnOverlays } from "./turn-live-overlay-cache.js";
import type { TraceContext, TraceId, TurnId } from "../deps.js";

/**
 * 统一同步 runtime 队列自动 drain 门与 V4 投影（TurnError / 非保留 TurnCancelled 暂停自动 drain）。
 * 仅当自动 drain 门仍打开时才检查待 drain 项，并对 rebuildProjection 异常做保守降级，
 * 确保投影读取异常绝不阻断 appendTurnOutcomeEvent 写入终态事件。
 */
async function pauseQueueAutoDrainOnTurnFailure(
  runtime: AgentRuntimeInternal,
  options: {
    activeTurn: ActiveTurnSteeringState | undefined;
    coreError: { type: CoreErrorType };
    preserveQueueAutoDrainOnCancel: boolean;
    turnTraceContext: TraceContext;
    pauseEvenWhenQueueEmptyOnCancel?: boolean;
  },
): Promise<void> {
  const {
    activeTurn,
    coreError,
    preserveQueueAutoDrainOnCancel,
    turnTraceContext,
    pauseEvenWhenQueueEmptyOnCancel,
  } = options;
  const isCancelled = coreError.type === CoreErrorType.TurnCancelled;
  if (isCancelled && preserveQueueAutoDrainOnCancel) return;
  if (!runtime.queueAutoDrain && !runtime.queueExternalDrainActive) return;
  if (isCancelled && pauseEvenWhenQueueEmptyOnCancel) {
    runtime.queueAutoDrain = false;
    runtime.queueExternalDrainActive = false;
    return;
  }
  let hasPendingInputs = activeTurn ? activeTurn.pendingInputs.length > 0 : false;
  if (!hasPendingInputs) {
    try {
      hasPendingInputs = (await runtime.rebuildProjection()).pendingSteerInputs.length > 0;
    } catch (projectionError) {
      hasPendingInputs = true;
      runtime.logger?.warn("Failed to inspect pending queue during turn failure cleanup", {
        ...traceContextToLogContext(turnTraceContext),
        errorMessage:
          projectionError instanceof Error ? projectionError.message : String(projectionError),
        event: "turn.failure_queue_pause_projection_failed",
        module: "core.runtime",
      });
    }
  }
  if (hasPendingInputs) {
    runtime.queueAutoDrain = false;
    runtime.queueExternalDrainActive = false;
  }
}

export async function failSubcommandTurn(
  runtime: AgentRuntimeInternal,
  error: unknown,
  options: {
    abortSignal?: AbortSignal;
    activeTurn: ActiveTurnSteeringState;
    events: SessionEvent[];
    fallbackMessage: string;
    inputId?: string;
    logEvent: string;
    logLabel: string;
    onOutcomeRecorded?: () => void;
    pauseEvenWhenQueueEmptyOnCancel?: boolean;
    startedAt: number;
    turnId: TurnId;
    turnPhase: "compact" | "rewind";
    turnTraceContext: TraceContext;
  },
): Promise<never> {
  const coreError = createTurnFailureError(error, options.abortSignal, options.fallbackMessage);
  const preserveQueueAutoDrainOnCancel =
    coreError.type === CoreErrorType.TurnCancelled &&
    runtime.activeForegroundExecution?.preserveQueueAutoDrainOnCancel === true;
  await pauseQueueAutoDrainOnTurnFailure(runtime, {
    activeTurn: options.activeTurn,
    coreError,
    preserveQueueAutoDrainOnCancel,
    turnTraceContext: options.turnTraceContext,
    pauseEvenWhenQueueEmptyOnCancel: options.pauseEvenWhenQueueEmptyOnCancel,
  });
  await appendTurnOutcomeEvent(runtime, {
    coreError,
    events: options.events,
    durationMs: Date.now() - options.startedAt,
    turnPhase: options.turnPhase,
    inputId: options.inputId,
    traceContext: options.turnTraceContext,
    fallbackMessage: options.fallbackMessage,
    logEvent: options.logEvent,
    logLabel: options.logLabel,
    preserveQueueAutoDrainOnCancel,
  });
  options.onOutcomeRecorded?.();
  await recordTurnUsageFact(runtime, {
    completedAt: Date.now(),
    error: coreError,
    events: options.events,
    startedAt: options.startedAt,
    status: coreError.type === CoreErrorType.TurnCancelled ? "cancelled" : "error",
    traceContext: options.turnTraceContext,
    turnId: options.turnId,
  });
  throw coreError;
}

export async function failRegularTurn(
  this: AgentRuntimeInternal,
  error: unknown,
  context: {
    activeTurn: ActiveTurnSteeringState | undefined;
    events: SessionEvent[];
    loopState: RegularTurnLoopState | undefined;
    options: ExecuteTurnOptions | undefined;
    startedTarget: SessionGoal | null;
    targetRunInputID: string;
    turnAbortSignal: AbortSignal;
    turnId: TurnId;
    turnMachine: TurnMachineImpl;
    turnPhase?: string;
    turnStartedAtMs: number;
    turnTraceContext: TraceContext;
    userMessageId: MessageId | undefined;
    onOutcomeRecorded?: () => void;
  },
  updateStartedTarget: (target: SessionGoal | null) => void,
): Promise<never> {
  const {
    activeTurn,
    events,
    loopState,
    options,
    startedTarget,
    targetRunInputID,
    turnAbortSignal,
    turnId,
    turnMachine,
    turnStartedAtMs,
    turnTraceContext,
    userMessageId,
  } = context;
  // 中途取消/失败但已提交过前序工具步骤的轮次同样保活其历史 overlay 锚点，避免下轮续聊冷重灌。
  captureLiveTurnOverlays(this, loopState);
  // 临时预览在失败/取消时同样属于本轮资源，不能只在成功路径清理后留住后台服务。
  await cleanupTurnBackgroundBash(this, turnId, turnTraceContext);
  const coreError = createTurnFailureError(error, turnAbortSignal, "Turn execution failed");
  const preserveQueueAutoDrainOnCancel =
    coreError.type === CoreErrorType.TurnCancelled &&
    this.activeForegroundExecution?.preserveQueueAutoDrainOnCancel === true;
  const finishedTarget = await this.finishTargetTurnAccounting({
    endedAtMs: Date.now(),
    inputID: targetRunInputID,
    startedTarget,
    status: coreError.type === CoreErrorType.TurnCancelled ? "paused" : undefined,
    traceContext: turnTraceContext,
  });
  if (finishedTarget?.targetID === startedTarget?.targetID) {
    updateStartedTarget(finishedTarget);
  }
  if (coreError.type === CoreErrorType.TurnCancelled) {
    await this.pauseActiveTargetForCancellation(turnTraceContext);
    if (activeTurn) {
      await this.fallbackPendingGuidesToQueue({
        activeTurn,
        events,
        reasonCode: "guide.turnInterrupted",
        traceContext: turnTraceContext,
      });
    }
  }
  await pauseQueueAutoDrainOnTurnFailure(this, {
    activeTurn,
    coreError,
    preserveQueueAutoDrainOnCancel,
    turnTraceContext,
  });

  // background wake 可能在 loopState 初始化前取消；此时仍要保留已 dequeue 的结果事实。
  const backgroundSubagentResultConsumed =
    options?.backgroundSubagentResultConsumed === true ||
    loopState?.backgroundSubagentResultConsumed === true;
  const workflowResultConsumed =
    options?.workflowResultConsumed === true || loopState?.workflowResultConsumed === true;
  await appendTurnOutcomeEvent(this, {
    coreError,
    events,
    durationMs: Date.now() - (activeTurn ? turnMachine.state.startedAt.getTime() : turnStartedAtMs),
    turnPhase: context.turnPhase ?? turnMachine.state.phase,
    inputId: options?.inputId,
    traceContext: turnTraceContext,
    fallbackMessage: "Turn execution failed",
    logEvent: "turn.failed",
    logLabel: "Turn",
    preserveQueueAutoDrainOnCancel,
    backgroundSubagentResultConsumed,
    workflowResultConsumed,
    historyRoundCount: loopState?.historyRoundCount,
  });
  context.onOutcomeRecorded?.();
  await recordTurnUsageFact(this, {
    completedAt: Date.now(),
    error: coreError,
    events,
    startedAt: turnStartedAtMs,
    status: coreError.type === CoreErrorType.TurnCancelled ? "cancelled" : "error",
    traceContext: turnTraceContext,
    turnId,
    userMessageId,
  });
  await recordMemoryEffectTurn(this, {
    state: loopState,
    events,
    status: coreError.type === CoreErrorType.TurnCancelled ? "cancelled" : "error",
  });
  throw coreError;
}

export async function cleanupBrowserTurnControl(
  runtime: AgentRuntimeInternal,
  turnId: TurnId,
  turnTraceContext: TraceContext,
): Promise<void> {
  try {
    const cleanup = await runtime.browserControlPort?.turnEnded?.({
      sessionId: runtime.sessionId,
      turnId: String(turnId),
      traceContext: turnTraceContext,
    });
    if (cleanup?.phase === "cleanup_pending")
      runtime.logger?.warn("Browser turn cleanup awaiting confirmation", {
        event: "browser.turn_cleanup.pending",
        reason: cleanup.reason,
        turnId: String(turnId),
        traceId: turnTraceContext.traceId,
      });
  } catch (error) {
    // 生命周期清理失败不能覆盖已经完成/失败的主 turn；backend 会在 session close 再兜底释放。
    runtime.logger?.warn("Browser turn cleanup failed", {
      error: error instanceof Error ? error.message : String(error),
      event: "browser.turn_cleanup.failed",
      turnId: String(turnId),
    });
  }
}

export async function completeHookBlockedTurn(
  this: AgentRuntimeInternal,
  context: {
    activeTurn: ActiveTurnSteeringState;
    events: SessionEvent[];
    options: ExecuteTurnOptions | undefined;
    startedTarget: SessionGoal | null;
    targetRunInputID: string;
    traceId: TraceId;
    turnId: TurnId;
    turnMachine: TurnMachineImpl;
    turnStartedAtMs: number;
    turnTraceContext: TraceContext;
    userPromptHookResult: HookRunResult;
  },
  updateTurnMachine: (machine: TurnMachineImpl) => void,
): Promise<TurnResult> {
  const {
    activeTurn,
    events,
    options,
    startedTarget,
    targetRunInputID,
    traceId,
    turnId,
    turnStartedAtMs,
    turnTraceContext,
    userPromptHookResult,
  } = context;
  const response = userPromptHookResult.stopReason ?? "Prompt blocked by UserPromptSubmit hook.";
  if (activeTurn) activeTurn.steerable = false;
  const turnMachine = new TurnMachineImpl(context.turnMachine.complete(response, "success"));
  // Hook 的完成态在持久化之前即属于本轮；后续写入失败时仍由外层同一状态处理失败。
  updateTurnMachine(turnMachine);
  const turnUsage = createModelUsageSummaryFromEvents(events);
  const completeEvent = this.createEvent(
    SessionEventType.TurnComplete,
    {
      response,
      tokenCount: 0,
      usage: turnUsage,
      toolCallCount: 0,
      duration: Date.now() - turnMachine.state.startedAt.getTime(),
      resultType: "success",
      cacheStats: this.messageHistory.getCacheStats(),
      inputId: options?.inputId,
    },
    turnTraceContext,
  );
  await this.appendEvent(completeEvent, turnTraceContext);
  events.push(completeEvent);
  await recordTurnUsageFact(this, {
    completedAt: Date.now(),
    events,
    startedAt: turnStartedAtMs,
    status: "completed",
    traceContext: turnTraceContext,
    turnId,
  });
  this.turnNumber++;
  const projection = await this.rebuildProjection();
  await this.accountTargetTurnCompletion({
    inputID: targetRunInputID,
    startedAtMs: turnStartedAtMs,
    startedTarget,
    traceContext: turnTraceContext,
    usage: turnUsage,
  });
  return {
    response,
    turnId,
    traceId,
    usage: turnUsage,
    events,
    projection,
  };
}
