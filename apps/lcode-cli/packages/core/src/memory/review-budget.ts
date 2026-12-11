import type { Model, ModelRequest, ModelUsage } from "@lcode/contracts";
import { auxiliaryModelOptions } from "../model/auxiliary-model-options.js";
import { estimateTokens } from "../context/utils.js";
import type { ToolExecutionContext } from "../tool/types.js";
import { MemoryReviewError, REVIEW_REQUEST_TOKEN_RESERVE } from "./review-common.js";
import { memoryReviewProfile } from "./review-profile.js";

type ReviewPhase = "generation" | "verification";
type BudgetReason =
  | "request-characters"
  | "request-tokens"
  | "model-context"
  | "response-characters"
  | "item-count";

export function assertReviewBudget(
  actual: number,
  limit: number,
  phase: ReviewPhase,
  reason: BudgetReason,
): void {
  if (actual > limit)
    throw new MemoryReviewError("budget_exceeded", phase, reason, { actual, limit });
}

export function createReviewRequest(
  messages: ModelRequest["messages"],
  model: Model,
  context: ToolExecutionContext,
  phase: ReviewPhase,
): ModelRequest {
  const profile = memoryReviewProfile(context);
  const target =
    phase === "generation"
      ? profile.generationOutputTokenLimit
      : profile.verificationOutputTokenLimit;
  const maxOutputTokens = Math.min(target, Math.floor(model.optionSpecs.maxOutputTokens.max));
  const options = { ...auxiliaryModelOptions(model), maxOutputTokens };
  if (context.sessionMemoryCommandId && model.options?.reasoningLevel)
    options.reasoningLevel = model.options.reasoningLevel;
  const request: ModelRequest = { messages, options, tools: [], abortSignal: context.abortSignal };
  const encoded = JSON.stringify(request);
  const estimatedTokens = estimateTokens(encoded);
  assertReviewBudget(encoded.length, profile.requestCharacterLimit, phase, "request-characters");
  assertReviewBudget(estimatedTokens, profile.requestTokenLimit, phase, "request-tokens");
  const window = Math.floor(model.properties.contextWindow);
  if (context.sessionMemoryCommandId) {
    // 按本阶段实际编码的请求估算剩余空间，避免较大的目标上限挤掉原本可用的正文预算。
    const remaining = window - estimatedTokens - REVIEW_REQUEST_TOKEN_RESERVE;
    options.maxOutputTokens = Math.min(maxOutputTokens, Math.max(1, remaining));
  }
  assertReviewBudget(
    estimatedTokens + options.maxOutputTokens + REVIEW_REQUEST_TOKEN_RESERVE,
    window,
    phase,
    "model-context",
  );
  return request;
}

export function observeReviewOutputUsage(
  usage: ModelUsage | undefined,
  limit: number,
  context: ToolExecutionContext,
  phase: ReviewPhase,
): void {
  const actual = usage?.outputTokens;
  // 原因：usage 是供应商事后计量，可能含推理或偏差；不能把完整 stop JSON 误判为截断。
  // 请求仍有 maxOutputTokens，响应字符/候选数量和独立核验继续决定是否允许提交。
  if (actual !== undefined && Number.isFinite(actual) && actual > limit)
    context.observeMemoryReviewDiagnostic?.({ phase, reason: "output-token-usage", actual, limit });
}
