import { createHash } from "node:crypto";
import {
  CompactPhase,
  CompactReason,
  CompactTrigger,
  createMessageId,
  createPartId,
} from "../deps.js";
import type { Model, TraceContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import type {
  CompactConversationAttempt,
  CompactSummaryAttemptResult,
} from "./compact-active-types.js";
import {
  estimateRuntimeEntryTokens,
  isModelContextExceededError,
  isTurnCancellationError,
  resolveCompactInputBudgetTokens,
  resolveCompactMaxPreservedTokens,
} from "../helpers/index.js";

export type ReadyCompact = {
  context: CompactConversationAttempt;
  summary: CompactSummaryAttemptResult;
  lastMessageId: AgentRuntimeInternal["latestConversationMessageId"];
};

export function backgroundIdentity(
  runtime: AgentRuntimeInternal,
  model: Model,
  entries: readonly RuntimeMessageEntry[],
) {
  return {
    branch: runtime.branchGeneration,
    model: JSON.stringify([
      model.providerId,
      model.modelId,
      model.options,
      model.properties,
      model.nativeCompactionCapability,
      model.executionPolicy,
      model.privacyScope,
    ]),
    entries,
  };
}

export function backgroundPrefixDigest(entries: readonly RuntimeMessageEntry[]): string {
  const hash = createHash("sha256");
  let bytes = 0;
  for (const entry of entries) {
    const serialized = JSON.stringify(entry);
    bytes += Buffer.byteLength(serialized);
    if (bytes > 64 * 1024 * 1024)
      throw new Error("Background compact prefix exceeds fingerprint budget");
    hash
      .update(String(Buffer.byteLength(serialized)))
      .update(":")
      .update(serialized);
  }
  return hash.digest("hex");
}

export function backgroundScope(runtime: AgentRuntimeInternal): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        runtime.sessionId,
        runtime.config.workspaceIdentity?.trim() || runtime.workspaceRoot,
      ]),
    )
    .digest("hex");
}

export function backgroundCompactEligible(runtime: AgentRuntimeInternal): boolean {
  return Boolean(
    runtime.sessionStore &&
    !runtime.shuttingDown &&
    runtime.config.compact?.enabled !== false &&
    !["workflow_child", "nested_workflow_child", "subagent_child"].includes(
      runtime.config.taskType ?? "",
    ),
  );
}

export function backgroundAttempt(
  runtime: AgentRuntimeInternal,
  model: Model,
  entries: readonly RuntimeMessageEntry[],
  traceContext: TraceContext,
  threshold: number,
): CompactConversationAttempt {
  const useMidConversationSystem =
    runtime.config.midConversationSystem?.mode === "force" ||
    model.properties.supportsMidConversationSystem;
  const inputBudgetTokens = resolveCompactInputBudgetTokens(model);
  const maxPreservedTokens = resolveCompactMaxPreservedTokens(inputBudgetTokens);
  const preCompactTokenCount = estimateRuntimeEntryTokens(entries, { useMidConversationSystem });
  return {
    policyIdentity: backgroundIdentity(runtime, model, entries).model,
    activeEntries: entries,
    compactModel: model,
    compactTools: [],
    attempt: 1,
    maxAttempts: 1,
    compactReason: CompactReason.ContextLimit,
    customInstructions: undefined,
    events: [],
    inputBudgetTokens,
    maxPreservedTokens,
    phase: CompactPhase.PreRequest,
    trigger: CompactTrigger.Auto,
    turnTraceContext: traceContext,
    preCompactTokenCount,
    useMidConversationSystem,
    compactTimeline: {
      operationId: `cmp_${crypto.randomUUID()}`,
      messageId: createMessageId(),
      partId: createPartId(),
      trigger: CompactTrigger.Auto,
      phase: CompactPhase.PreRequest,
      compactReason: CompactReason.ContextLimit,
      startedAt: Date.now(),
      preCompactTokenCount,
    },
    options: {
      activeEntries: entries,
      model,
      backgroundCandidate: true,
      autoCompactThreshold: threshold,
    },
  };
}

export function classifyBackgroundCompactFailureReason(error: unknown): string {
  if (isTurnCancellationError(error)) return "cancelled";
  if (isModelContextExceededError(error)) return "provider_context_exceeded";
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (message.includes("no durable preserved tail")) return "no_durable_tail";
  if (message.includes("incomplete") || message.includes("Failed to generate compact summary")) {
    return "summary_failed";
  }
  return "model_error";
}

/**
 * 原因：后台候选 pending 期间前台可能继续执行大工具步，若原样拼接超预算的 appended，
 * 激活后仍超窗并立刻触发同一步第二次压缩。修复依据：超出保留尾硬预算时放弃旧候选，交由前台单次受控压缩接管。
 */
export function isMergedPreservedTailWithinBudget(
  runtime: AgentRuntimeInternal,
  model: Model,
  mergedPreserved: readonly RuntimeMessageEntry[],
): boolean {
  const useMidConversationSystem =
    runtime.config.midConversationSystem?.mode === "force" ||
    model.properties.supportsMidConversationSystem;
  const maxPreservedTokens = resolveCompactMaxPreservedTokens(
    resolveCompactInputBudgetTokens(model),
  );
  return (
    estimateRuntimeEntryTokens(mergedPreserved, { useMidConversationSystem }) <= maxPreservedTokens
  );
}
