import {
  CompactPhase,
  CompactTrigger,
  estimateMessageTokens,
  traceContextToLogContext,
  type AutoCompactTokenOverride,
  type Model,
  type ModelSelection,
  type SessionEvent,
  type TraceContext,
} from "../deps.js";
import type { AutoCompactDecision } from "../../compact/policy.js";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import { isTurnCancellationError } from "../helpers/turn-errors.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RunModelTextRequestOptions } from "../types.js";
import { createRuntimeModel } from "./runtime-model.js";
import type { AutoCompactLoopContext } from "./turn-loop-state.js";
import { findLatestCommittedAssistantUsage } from "./turn-model-step-usage.js";

/**
 * 切换模型会更新 context_prefix 中的模型标识，令 archiveUsageSignature 失效并清空 sourceEntries 上的 tokens。
 * 若切向更小窗口模型，沿用切换前 activeEntries 最近已提交 assistant 的真实用量基线评估是否超出新模型容量。
 */
export function resolveModelSwitchTokenOverrideFallback(
  runtime: AgentRuntimeInternal,
  destModel: Model,
  activeEntries: readonly RuntimeMessageEntry[],
  activeMessages: RunModelTextRequestOptions["messages"],
): AutoCompactTokenOverride | undefined {
  const prevLarger = resolvePreviousLargerWindowCompactModel(runtime, destModel, activeEntries);
  if (!prevLarger) return undefined;
  const latestUsage = findLatestCommittedAssistantUsage(activeEntries);
  if (!latestUsage) return undefined;
  const { baseline, messageIndex } = latestUsage;
  const tailEntries = activeEntries.slice(messageIndex + 1);
  const incrementalTokenCount = tailEntries.reduce((sum, entry) => {
    if (entry.kind === "attachment") {
      return sum + Math.ceil(entry.content.length / 4);
    }
    return sum + estimateMessageTokens([entry.message]);
  }, 0);
  const baseTokenCount =
    baseline.contextUsageTokens ?? baseline.inputTokens ?? estimateMessageTokens(activeMessages);
  return {
    baseTokenCount,
    cacheReadTokens: baseline.cacheReadTokens,
    cacheWriteTokens: baseline.cacheWriteTokens,
    contextUsageTokenCount: baseline.contextUsageTokens,
    incrementalTokenCount,
    outputTokens: baseline.outputTokens,
    source: "provider_usage",
    tokenCount: baseTokenCount + incrementalTokenCount,
  };
}

/**
 * 当用户中途从大上下文窗口模型切换至小窗口模型且当前上下文超过目标小模型阈值时，
 * 优先使用仍能完整容纳历史上下文的原大模型生成便携文本摘要（forcePortableSummary=true），
 * 若原大模型凭据失效或请求失败则优雅回退至目标小模型摘要路径。
 */
export async function runModelSwitchAwareAutoCompact(
  runtime: AgentRuntimeInternal,
  turnTraceContext: TraceContext,
  events: SessionEvent[],
  abortSignal: AbortSignal | undefined,
  context: AutoCompactLoopContext,
  decision: AutoCompactDecision,
  activeEntries: readonly RuntimeMessageEntry[],
) {
  const baseOptions = {
    abortSignal,
    archiveReadAvailable: context.archiveReadAvailable,
    ...(context.maxRetainedHistoricalMedia !== undefined
      ? { maxRetainedHistoricalMedia: context.maxRetainedHistoricalMedia }
      : {}),
    compactContextTelemetry: {
      inputTokens: decision.tokenCount,
      policyContextWindowTokens: decision.contextWindow,
      thresholdTokens: decision.threshold,
      tokenSource: decision.tokenSource,
    },
    autoCompactThreshold: decision.threshold,
    compactReason: context.compactReason,
    phase: context.phase,
    trigger: CompactTrigger.Auto,
    activeEntries,
  };

  const previousLargerModel =
    context.phase === CompactPhase.PreRequest
      ? resolvePreviousLargerWindowCompactModel(runtime, context.model, activeEntries)
      : undefined;

  if (previousLargerModel) {
    try {
      const preCompacted = await runtime.compactActiveConversation(
        undefined,
        turnTraceContext,
        events,
        {
          ...baseOptions,
          forcePortableSummary: true,
          singleAttempt: true,
          model: previousLargerModel,
        },
      );
      runtime.logger?.info(
        "Pre-compacted context with previous larger-window model before switch",
        {
          ...traceContextToLogContext(turnTraceContext),
          event: "compact.auto.model_switch_precompacted",
          fromContextWindow: previousLargerModel.properties.contextWindow,
          fromModel: `${previousLargerModel.providerId}/${previousLargerModel.modelId}`,
          module: "core.runtime",
          toContextWindow: context.model.properties.contextWindow,
          toModel: `${context.model.providerId}/${context.model.modelId}`,
        },
      );
      return preCompacted;
    } catch (error) {
      if (isTurnCancellationError(error, abortSignal)) {
        throw error;
      }
      runtime.logger?.warn(
        "Previous larger-window model failed during pre-switch compaction; falling back to destination model",
        {
          ...traceContextToLogContext(turnTraceContext),
          errorMessage: error instanceof Error ? error.message : String(error),
          event: "compact.auto.model_switch_source_failed_fallback",
          fromModel: `${previousLargerModel.providerId}/${previousLargerModel.modelId}`,
          module: "core.runtime",
          toModel: `${context.model.providerId}/${context.model.modelId}`,
        },
      );
    }
  }

  return await runtime.compactActiveConversation(undefined, turnTraceContext, events, {
    ...baseOptions,
    ...(context.model ? { model: context.model } : {}),
  });
}

function resolvePreviousLargerWindowCompactModel(
  runtime: AgentRuntimeInternal,
  destModel: Model,
  activeEntries: readonly RuntimeMessageEntry[],
): Model | undefined {
  const prevSelection = findPreviousMainModelSelection(runtime, activeEntries);
  if (!prevSelection) return undefined;
  if (
    prevSelection.providerId === destModel.providerId &&
    prevSelection.modelId === destModel.modelId
  ) {
    return undefined;
  }

  try {
    const prevModel = createRuntimeModel(runtime, { selection: prevSelection });
    if (prevModel.properties.contextWindow > destModel.properties.contextWindow) {
      return prevModel;
    }
  } catch {
    // 旧模型凭据可能已撤销或供应商下架；直接回退目标模型压缩。
    return undefined;
  }
  return undefined;
}

function findPreviousMainModelSelection(
  runtime: AgentRuntimeInternal,
  activeEntries: readonly RuntimeMessageEntry[],
): ModelSelection | undefined {
  for (let index = activeEntries.length - 1; index >= 0; index--) {
    const entry = activeEntries[index];
    if (!entry || entry.kind === "attachment") continue;
    if (
      entry.message.role === "assistant" &&
      typeof entry.message.providerId === "string" &&
      typeof entry.message.modelId === "string" &&
      entry.message.providerId.length > 0 &&
      entry.message.modelId.length > 0
    ) {
      return {
        providerId: entry.message.providerId,
        modelId: entry.message.modelId,
      };
    }
  }
  return runtime.latestMainRequestTools?.selection;
}
