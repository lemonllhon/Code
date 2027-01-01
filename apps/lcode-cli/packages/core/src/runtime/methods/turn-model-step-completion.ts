import {
  contextPolicyObservationSchema,
  executionPolicyObservationSchema,
} from "@lcode/shared/provider-execution-policy";
import { SessionEventType } from "../deps.js";
import { buildTurnFileChangeSummary } from "../helpers/index.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RuntimeModelTextResult } from "../types.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import type { ModelStepExecution } from "./turn-model-step-types.js";
import { recordMainTurnCacheHitUsage, recordMainTurnModelUsage } from "./turn-model-step-usage.js";
import { persistWorkspaceGitTurnDiffEntry } from "./workspace-git-turn-diff-persistence.js";

// 每次真实调用都保留完成事件和计费用量。正文只取提交阶段核验后的内容，不能复用供应商原文。
export async function recordCompletedModelStep(
  this: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  execution: ModelStepExecution,
  result: RuntimeModelTextResult,
  toolCallCount: number,
  markupBlocked = false,
): Promise<void> {
  const {
    assistantMessageId,
    executionContextWindow,
    model,
    modelTraceContext,
    querySource,
    networkEventStartIndex,
    modelStartedAt,
  } = execution;
  const cacheHit =
    querySource === "main_turn" ? recordMainTurnCacheHitUsage(this, result.usage) : undefined;
  const supportsTurnFileChanges = querySource === "main_turn" || querySource === "subagent";
  const fileChanges =
    supportsTurnFileChanges && toolCallCount === 0
      ? buildTurnFileChangeSummary(this.currentTurnFileChanges, {
          targetMessageId: state.userMessageId ? String(state.userMessageId) : undefined,
        })
      : undefined;
  // ModelComplete 只结算用量，实时正文必须走与供应商相同的事件通道。
  // 仅在纠偏交付尚未发布的本地提示或非流式正文时补发，已显示的前文由投影原位核对。
  const published = result.publishedTextLength ?? 0;
  if (
    (markupBlocked || state.turnRequestState.rawToolMarkupRetryCount) &&
    !published &&
    !toolCallCount &&
    state.modelResponse
  ) {
    for (const kind of ["text_start", "text_delta", "text_end"] as const) {
      await this.emitModelStreamingEvent(
        {
          assistantMessageId,
          kind,
          delta: kind === "text_delta" ? state.modelResponse : "",
          done: false,
        },
        modelTraceContext,
        state.events,
      );
    }
  }
  const modelCompleteEvent = this.createEvent(
    SessionEventType.ModelComplete,
    {
      content: state.modelResponse,
      ...(markupBlocked && published ? { rawToolMarkupPrefixLength: published } : {}),
      // 桌面 continuous 实时事件附带 contextWindow，供长任务 context meter 实时计算。
      ...(executionContextWindow !== undefined ? { contextWindow: executionContextWindow } : {}),
      contextSample: {
        ...(contextPolicyObservationSchema.safeParse(result.providerMetadata?.contextPolicy).success
          ? {
              contextPolicy: contextPolicyObservationSchema.parse(
                result.providerMetadata?.contextPolicy,
              ),
            }
          : {}),
        ...(executionPolicyObservationSchema.safeParse(result.providerMetadata?.executionPolicy)
          .success
          ? {
              privacy: executionPolicyObservationSchema.parse(
                result.providerMetadata?.executionPolicy,
              ),
            }
          : {}),
        assistantMessageId,
        providerId: String(model.providerId),
        modelId: String(model.modelId),
      },
      querySource,
      stopReason: result.finishReason,
      usage: result.usage,
      ...(cacheHit ? { cacheHit } : {}),
      ...(fileChanges ? { fileChanges } : {}),
      ...(querySource === "main_turn" && result.contextUsageBreakdown
        ? { contextUsageBreakdown: result.contextUsageBreakdown }
        : {}),
      toolCallCount,
    },
    modelTraceContext,
  );
  await this.appendEvent(modelCompleteEvent, modelTraceContext);
  state.events.push(modelCompleteEvent);
  if (fileChanges) {
    await persistWorkspaceGitTurnDiffEntry(
      this,
      modelCompleteEvent,
      state.userMessageId,
      fileChanges,
      modelTraceContext,
    );
  }
  this.lastAssistantCompletedAtMs = Date.now();
  await recordMainTurnModelUsage(this, state, {
    assistantMessageId,
    model,
    modelTraceContext,
    networkEventStartIndex,
    result,
    startedAt: modelStartedAt,
    status: "completed",
    toolCallCount,
  });
}
