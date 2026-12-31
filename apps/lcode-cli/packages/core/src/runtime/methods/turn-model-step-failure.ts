import { createRuntimeAssistantEntry } from "../../agent/message-history.js";
import {
  projectExecutionErrorPayload,
  isModelContextExceededError,
  isTurnCancellationError,
} from "../helpers/index.js";
import type { RuntimeModelStreamSnapshot } from "../types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { persistCancelledStreamSnapshot } from "./cancelled-stream-persistence.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { recordModelHistoryRound } from "./turn-loop-state.js";
import { recordMainTurnModelUsage } from "./turn-model-step-usage.js";
import {
  commitTurnRequestEntries,
  completeOutputTokenRecovery,
  hasAssistantReasoningContent,
} from "./turn-output-token-continuation.js";
import {
  activateExecutionFailoverAtSafeBoundary,
  canActivateExecutionFailoverAtSafeBoundary,
  planFallbackTarget,
  classifyExecutionFailoverFailure,
  hasExecutionFailoverTarget,
  isExecutionFailoverRetryYieldClaimCurrent,
  markExecutionFailoverUnsafe,
  readExecutionFailoverRetryYieldClaim,
} from "./model-failover-router.js";
import type {
  ModelStepExecution,
  ModelStepOptions,
  ModelStepResult,
} from "./turn-model-step-types.js";
import {
  closeFailedModelStepAndActivateFailover,
  closeRetryYieldRecoveryStepIfNeeded,
  retainRetryYieldContinuation,
} from "./turn-model-step-failover.js";
import { recoverModelStepAfterContextExceeded } from "./turn-model-step-compact.js";
import { tryReactiveMediaOffloadRecovery } from "./reactive-media-offload-recovery.js";
import { tryWalletMediaRecovery } from "./wallet-media-recovery.js";

export async function recoverFailedModelStep(
  this: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  options: ModelStepOptions,
  execution: ModelStepExecution,
  failure: {
    error: unknown;
    latestStreamSnapshot: RuntimeModelStreamSnapshot;
    failedRequestId: string | undefined;
    userRequestedSwitch?: boolean;
  },
): Promise<ModelStepResult> {
  const {
    assistantCreatedAt,
    assistantMessageId,
    getRetryRequestIdentity,
    model,
    modelStartedAt,
    modelStepIndex,
    modelTraceContext,
    networkEventStartIndex,
    streamingToolCoordinator,
  } = execution;
  const { error, latestStreamSnapshot, failedRequestId } = failure;
  const userRequestedSwitch =
    failure.userRequestedSwitch === true && !state.turnAbortSignal.aborted;
  let finalError = error;
  await recordMainTurnModelUsage(this, state, {
    assistantMessageId,
    error: finalError,
    model,
    modelTraceContext,
    networkEventStartIndex,
    startedAt: modelStartedAt,
    status: state.turnAbortSignal.aborted || userRequestedSwitch ? "cancelled" : "error",
  });
  const failoverReason = userRequestedSwitch
    ? "userRequested"
    : classifyExecutionFailoverFailure(error, state.turnAbortSignal);
  // 有输出或失败结果不明确时撤销本子任务的自动接管授权，防止后续恢复路径重放。
  if (
    this.config.subagentPlanFallback &&
    (failoverReason !== "provider.rate_limited" ||
      latestStreamSnapshot.text ||
      latestStreamSnapshot.reasoning.length)
  ) {
    this.config.subagentPlanFallback = undefined;
  }
  const retryYieldClaim = readExecutionFailoverRetryYieldClaim(error);
  const retryYieldClaimWasCurrent = retryYieldClaim
    ? isExecutionFailoverRetryYieldClaimCurrent(this, retryYieldClaim)
    : false;
  const eligibleFailureFailover =
    failoverReason !== undefined &&
    failoverReason !== "provider.context_capacity" &&
    (hasExecutionFailoverTarget(this, state) ||
      (!latestStreamSnapshot.text &&
        !latestStreamSnapshot.reasoning.length &&
        planFallbackTarget(this, state, failoverReason))) &&
    canActivateExecutionFailoverAtSafeBoundary(this, state, failoverReason);
  const shouldAttemptFailureFailover =
    eligibleFailureFailover || retryYieldClaim !== undefined || userRequestedSwitch;
  const toolCallCountBeforeStreamRecovery = state.toolCallCount;
  const streamRecovery = await streamingToolCoordinator.recoverFromModelFailure(
    error,
    assistantCreatedAt,
    {
      ...(failedRequestId ? { failedRequestId } : {}),
      ...(shouldAttemptFailureFailover ? { allowProviderFailover: true } : {}),
    },
  );
  if (!streamRecovery.failoverSafe) markExecutionFailoverUnsafe(this, state);
  if (streamRecovery.recovered) {
    if (state.toolCallCount > toolCallCountBeforeStreamRecovery) {
      completeOutputTokenRecovery(state.turnRequestState);
    }
    if (shouldAttemptFailureFailover && streamRecovery.failoverSafe && failoverReason) {
      const activation = await activateExecutionFailoverAtSafeBoundary(this, state, {
        reasonCode: failoverReason,
        traceContext: modelTraceContext,
      });
      if (activation !== "activated" && retryYieldClaim) {
        retainRetryYieldContinuation(state, retryYieldClaim, model, getRetryRequestIdentity());
      }
      if (
        activation !== "activated" &&
        streamRecovery.providerFailoverOverrideUsed &&
        retryYieldClaim === undefined &&
        !userRequestedSwitch
      ) {
        throw finalError;
      }
    }
    return "continue";
  }
  if (shouldAttemptFailureFailover && streamRecovery.failoverSafe && failoverReason) {
    await streamingToolCoordinator.abandon("model_failed");
    const failover = await closeFailedModelStepAndActivateFailover.call(this, state, {
      assistantCreatedAt,
      assistantMessageId,
      model,
      modelTraceContext,
      reasonCode: failoverReason,
    });
    if (failover.activated) {
      return "continue";
    }
    if (userRequestedSwitch) {
      // B→C 在取消后覆盖且不可激活时，从已持久 checkpoint 继续 A；不重放工具或停止 Turn。
      await closeRetryYieldRecoveryStepIfNeeded.call(this, state, {
        assistantCreatedAt,
        assistantMessageId,
        failedStepClosed: failover.failedStepClosed,
        model,
        modelTraceContext,
        finish: "user_model_switch_recovered",
      });
      return "continue";
    }
    if (retryYieldClaim) {
      const claimStillCurrent = isExecutionFailoverRetryYieldClaimCurrent(this, retryYieldClaim);
      // decision 之后入队的新目标可能在真正激活时已不兼容。Adapter 已永久停止 A 的
      // 内部 retry，此处必须把失败 step 收口并重开 A；同 source 的动态能力变化也同样恢复。
      this.logger?.info("Recovering original model after a retry-yield claim could not activate", {
        claimStillCurrent,
        claimWasCurrent: retryYieldClaimWasCurrent,
        event: "model.failover.retry_yield_recovered",
        module: "core.runtime",
        policyRevision: retryYieldClaim.policyRevision,
        sourceCommandId: retryYieldClaim.sourceCommandId,
      });
      retainRetryYieldContinuation(state, retryYieldClaim, model, getRetryRequestIdentity());
      await closeRetryYieldRecoveryStepIfNeeded.call(this, state, {
        assistantCreatedAt,
        assistantMessageId,
        failedStepClosed: failover.failedStepClosed,
        model,
        modelTraceContext,
      });
      return "continue";
    }
  }
  await streamingToolCoordinator.abandon(
    state.turnAbortSignal.aborted ? "cancelled" : "model_failed",
  );
  if (state.turnAbortSignal.aborted && isTurnCancellationError(finalError, state.turnAbortSignal)) {
    // 故障恢复已按真实输出判断是否可重试。取消时不能把未交付的清单草稿写回历史。
    const snapshot = options.checklistOnly
      ? { ...latestStreamSnapshot, text: "" }
      : latestStreamSnapshot;
    await persistCancelledStreamSnapshot(this, {
      assistantCreatedAt,
      assistantMessageId,
      snapshot,
      traceContext: modelTraceContext,
    });
    const reasoning = snapshot.reasoning.filter(hasAssistantReasoningContent);
    if (snapshot.text.length > 0 || reasoning.length > 0) {
      // 取消时 durable snapshot 已经持久化，但成功路径的 live history commit
      // 和 historyRoundCount 不会执行，导致当前进程与 cold resume 的 provider history 不一致。
      commitTurnRequestEntries(this, state.turnRequestState, [
        createRuntimeAssistantEntry(
          snapshot.text,
          undefined,
          reasoning,
          state.model
            ? { providerId: state.model.providerId, modelId: state.model.modelId }
            : undefined,
        ),
      ]);
      recordModelHistoryRound(state);
    }
  }
  const finalErrorRecord =
    finalError && typeof finalError === "object"
      ? (finalError as Record<string, unknown>)
      : undefined;
  const persistedErrorCode =
    typeof finalErrorRecord?.code === "string" ? finalErrorRecord.code : undefined;
  const persistedErrorProjection = projectExecutionErrorPayload(finalError);
  const persistedTurnResult = isTurnCancellationError(finalError, state.turnAbortSignal)
    ? "cancelled"
    : undefined;
  await this.persistAssistantMessage(
    assistantMessageId,
    state.userMessageId,
    assistantCreatedAt,
    {
      completed: Date.now(),
      error: {
        name: finalError instanceof Error ? finalError.name : "UnknownError",
        data: {
          message: finalError instanceof Error ? finalError.message : String(finalError),
          ...(persistedErrorCode ? { code: persistedErrorCode } : {}),
          // live TurnError 有结构化归因，但 transcript 过去未持久化，冷恢复后会丢成 runtime。
          ...(persistedErrorProjection.attribution
            ? { attribution: persistedErrorProjection.attribution }
            : {}),
          // 用户 Stop 的模型中止过去只持久化通用 error name/message，
          // cold hydration 无法区分正常取消和真实 provider 失败，最终错误地生成 TurnError。
          ...(persistedTurnResult ? { turnResult: persistedTurnResult } : {}),
        },
      },
    },
    modelTraceContext,
    model,
  );
  if (
    await tryWalletMediaRecovery(this, state, execution, {
      error: finalError,
      partialText: latestStreamSnapshot.text,
      safe: streamRecovery.failoverSafe,
      failedRequestId,
    })
  ) {
    await closeRetryYieldRecoveryStepIfNeeded.call(this, state, {
      assistantCreatedAt,
      assistantMessageId,
      failedStepClosed: false,
      finish: "user_media_input_recovered",
      model,
      modelTraceContext,
    });
    return "continue";
  }
  if (
    await tryReactiveMediaOffloadRecovery(this, state, options, execution, {
      error: finalError,
      partialText: latestStreamSnapshot.text,
      safe: streamRecovery.failoverSafe,
      failedRequestId,
    })
  ) {
    return "continue";
  }
  // 压缩后也会重发模型请求，不能绕过脱敏缓冲中尚未确认的远端工具执行。
  if (!streamRecovery.providerExecutionUnconfirmed && isModelContextExceededError(finalError)) {
    if (
      await recoverModelStepAfterContextExceeded.call(
        this,
        state,
        finalError,
        modelStepIndex,
        options.requestEntries,
        options.archiveReadAvailable,
      )
    ) {
      return "continue";
    }
    if (
      streamRecovery.failoverSafe &&
      hasExecutionFailoverTarget(this, state) &&
      (
        await closeFailedModelStepAndActivateFailover.call(this, state, {
          assistantCreatedAt,
          assistantMessageId,
          model,
          modelTraceContext,
          reasonCode: "provider.context_capacity",
        })
      ).activated
    ) {
      return "continue";
    }
  }
  throw finalError;
}
