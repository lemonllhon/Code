import {
  estimateMessageTokens,
  getMessagesToSummarize,
  type CompactModelMessage,
} from "./manual.js";
import { groupByAssistantStartedRounds } from "./rounds.js";

export { DEFAULT_CONTEXT_WORKING_TOKENS as DEFAULT_COMPACT_WORKING_CONTEXT_TOKENS } from "@lcode/shared/provider-execution-policy";
import { DEFAULT_CONTEXT_WORKING_TOKENS as DEFAULT_COMPACT_WORKING_CONTEXT_TOKENS } from "@lcode/shared/provider-execution-policy";
export const COMPACT_WORKING_HEADROOM_TOKENS = 32_000;
export const MIN_COMPACT_RECLAIMABLE_TOKENS = 8_192;
export const COMPACT_RECENT_ROUNDS_TO_PRESERVE = 2;

/** Pure working-set policy: never changes the provider's real context window or output settings. */
export function resolveCompactWorkingBudget(input: {
  capacityThreshold: number;
  messages: readonly CompactModelMessage[];
  workingContextTokens?: number;
  estimatedTokenCount?: number;
}): { threshold: number; protectedTokens: number; reclaimableTokens: number } {
  const body = getMessagesToSummarize(input.messages);
  const groups = groupByAssistantStartedRounds(body, (message) => message.role);
  // 保护集独立于“至少两个可摘要组”的选择限制；否则刚保留的两轮会被立即再次摘要。
  const keep = Math.min(COMPACT_RECENT_ROUNDS_TO_PRESERVE, groups.length);
  const recent = keep > 0 ? groups.slice(-keep).flat() : [];
  const bodyTokens = estimateMessageTokens(body);
  const recentTokens = estimateMessageTokens(recent);
  const protectedTokens =
    Math.max(0, (input.estimatedTokenCount ?? estimateMessageTokens(input.messages)) - bodyTokens) +
    recentTokens;
  const candidate = input.workingContextTokens;
  const desired =
    typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0
      ? Math.floor(candidate)
      : DEFAULT_COMPACT_WORKING_CONTEXT_TOKENS;
  return {
    threshold: Math.min(
      input.capacityThreshold,
      Math.max(desired, protectedTokens + COMPACT_WORKING_HEADROOM_TOKENS),
    ),
    protectedTokens,
    reclaimableTokens: Math.max(0, bodyTokens - recentTokens),
  };
}
