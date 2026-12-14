import type { Model } from "../deps.js";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";

const DEFAULT_OUTPUT_RESERVE_TOKENS = 32_000;
export const COMPACT_MAX_PRESERVED_TAIL_BUDGET_RATIO = 0.55;

/**
 * 原因：压缩保留尾此前仅按最近轮数（2 轮）或重选扩尾决定，没有任何输入预算上限，
 * 导致保留尾自身超过模型输入窗口（日志实测 1.21M vs 851k）并引发连续超限失败。
 * 修复依据：按有效上下文窗口扣除输出预留算出输入预算，并将保留尾硬限制在输入预算的 55% 内。
 */
export function resolveCompactInputBudgetTokens(
  model: Model,
  policyContextWindowTokens?: number,
): number {
  const rawModelWindow = model.properties.contextWindow;
  const modelWindow =
    typeof rawModelWindow === "number" && Number.isFinite(rawModelWindow) && rawModelWindow > 0
      ? Math.floor(rawModelWindow)
      : 128_000;
  const effectiveWindow =
    typeof policyContextWindowTokens === "number" &&
    Number.isFinite(policyContextWindowTokens) &&
    policyContextWindowTokens > 0
      ? Math.min(modelWindow, Math.floor(policyContextWindowTokens))
      : modelWindow;
  const rawMaxOutput = model.optionSpecs?.maxOutputTokens?.max;
  const desiredOutputReserve =
    typeof rawMaxOutput === "number" && Number.isFinite(rawMaxOutput) && rawMaxOutput > 0
      ? Math.floor(rawMaxOutput)
      : DEFAULT_OUTPUT_RESERVE_TOKENS;
  const outputReserve = Math.min(desiredOutputReserve, Math.floor(effectiveWindow * 0.5));
  return Math.max(1, effectiveWindow - outputReserve);
}

export function resolveCompactMaxPreservedTokens(inputBudgetTokens: number): number {
  if (!Number.isFinite(inputBudgetTokens) || inputBudgetTokens <= 0) {
    return 1;
  }
  return Math.max(1, Math.floor(inputBudgetTokens * COMPACT_MAX_PRESERVED_TAIL_BUDGET_RATIO));
}

export function capGroupsToPreserveByTokenBudget(input: {
  groups: readonly RuntimeMessageEntry[][];
  requestedGroups: number;
  maxPreservedTokens?: number;
  estimateGroupTokens: (group: readonly RuntimeMessageEntry[]) => number;
}): number {
  if (input.requestedGroups <= 0 || input.groups.length === 0) return 0;
  const limit = input.maxPreservedTokens;
  if (limit === undefined || !Number.isFinite(limit) || limit <= 0) {
    return Math.min(input.requestedGroups, input.groups.length);
  }

  const maxCount = Math.min(input.requestedGroups, input.groups.length);
  let preservedCount = 0;
  let accumulatedTokens = 0;
  for (let offset = 1; offset <= maxCount; offset += 1) {
    const group = input.groups[input.groups.length - offset];
    if (!group) break;
    const groupTokens = input.estimateGroupTokens(group);
    if (accumulatedTokens + groupTokens > limit) {
      break;
    }
    accumulatedTokens += groupTokens;
    preservedCount += 1;
  }
  return preservedCount;
}

export function countRecentGroupsToCoverTokenGap(
  groupTokenEstimates: readonly number[],
  groupCount: number,
  tokenGap: number,
): number {
  if (tokenGap <= 0 || groupCount <= 0) {
    return 0;
  }

  let tokensCovered = 0;
  let groupsCovered = 0;
  for (let index = groupCount - 1; index >= 0; index -= 1) {
    tokensCovered += groupTokenEstimates[index] ?? 0;
    groupsCovered += 1;
    if (tokensCovered >= tokenGap) break;
  }

  if (groupsCovered >= groupCount - 1) {
    return Math.max(1, Math.floor(groupCount / 2));
  }
  return Math.max(1, groupsCovered);
}
