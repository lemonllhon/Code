import {
  CompactPhase,
  CompactReason,
  CompactTrigger,
  countContextPrefixMessages,
  isCoreError,
  maybeLocalMicrocompactMessages,
} from "../deps.js";
import type { LocalMicrocompactPolicyConfig } from "../deps.js";
import {
  cloneModelMessageContent,
  cloneRuntimeMessageEntry,
  invalidateRuntimeTokenUsage,
  isRuntimeAttachmentEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import { buildProviderRequestMessages } from "./provider-request-messages.js";
import { createArchivedToolResultFolder } from "../../compact/tool-result-folding.js";
import {
  ARCHIVED_TOOL_RESULT_PREFIX,
  toolResultContentHash,
  type ArchivedToolResultIdentity,
} from "../../compact/tool-result-reference.js";
import { markFoldedReadRangesForReplay } from "./compact-post-reminders.js";
import type { ReadFileStateMap } from "../../tool/types.js";
import type { ModelMessageContent } from "@lcode/contracts";

interface FoldedResult {
  content: ModelMessageContent;
  contentHash: string;
}

export { buildPostCompactReadStateReminderEntries } from "./compact-post-reminders.js";
export { countCompactPreservedRuntimeMessages } from "./compact-preservation.js";
export {
  estimateRuntimeEntryTokens,
  getRuntimeEntriesToSummarize,
  hasEnoughRuntimeEntriesToCompact,
  selectCompactEntries,
  selectCompactEntriesAfterPromptTooLong,
  selectCompactEntriesForInitialPromptTooLong,
  truncateCompactSummaryRequestEntriesAfterPromptTooLong,
} from "./compact-selection.js";
export type { CompactEntrySelection } from "./compact-selection.js";

interface RuntimeMicrocompactResult {
  decision: ReturnType<typeof maybeLocalMicrocompactMessages>["decision"];
  entries: readonly RuntimeMessageEntry[];
  payload?: ReturnType<typeof maybeLocalMicrocompactMessages>["payload"];
  archived?: ArchivedToolResultIdentity[];
}

export function defaultCompactPhaseForTrigger(trigger: CompactTrigger): CompactPhase {
  switch (trigger) {
    case CompactTrigger.Auto:
      return CompactPhase.PreRequest;
    case CompactTrigger.Reactive:
      return CompactPhase.Reactive;
    case CompactTrigger.Manual:
    case CompactTrigger.Partial:
    case CompactTrigger.SessionMemory:
      return CompactPhase.StandaloneTurn;
  }
}

export function defaultCompactReasonForTrigger(trigger: CompactTrigger): CompactReason {
  switch (trigger) {
    case CompactTrigger.Auto:
      return CompactReason.ContextLimit;
    case CompactTrigger.Reactive:
      return CompactReason.ProviderOverflow;
    case CompactTrigger.Manual:
    case CompactTrigger.Partial:
      return CompactReason.UserRequested;
    case CompactTrigger.SessionMemory:
      return CompactReason.ContextLimit;
  }
}

export function compactFailureReasonFromError(error: unknown): string {
  if (isCoreError(error)) {
    return error.type;
  }
  return error instanceof Error && error.message.length > 0 ? error.message : "unknown";
}

export function buildPostCompactRuntimeEntries(
  activeEntries: readonly RuntimeMessageEntry[],
  summaryEntry: RuntimeMessageEntry,
  options: {
    postCompactReminderEntries?: readonly RuntimeMessageEntry[];
    preservedEntries?: readonly RuntimeMessageEntry[];
  } = {},
): RuntimeMessageEntry[] {
  // compact 后只保留 metadata 标记的 prefix，避免用户 literal <system-reminder> 被文本规则误留。
  const prefixCount = countContextPrefixMessages(activeEntries);
  return [
    ...activeEntries.slice(0, prefixCount).map(cloneRuntimeEntry),
    cloneRuntimeEntry(summaryEntry),
    ...(options.preservedEntries ?? []).map(cloneCompactPreservedRuntimeEntry),
    ...(options.postCompactReminderEntries ?? []).map(cloneRuntimeEntry),
  ];
}

export function maybeLocalMicrocompactRuntimeEntries(input: {
  config?: LocalMicrocompactPolicyConfig;
  entries: readonly RuntimeMessageEntry[];
  lastAssistantCompletedAtMs?: number;
  nowMs?: number;
  useMidConversationSystem?: boolean;
  sessionId?: string;
}): RuntimeMicrocompactResult {
  if (input.config?.enabled === false)
    return { decision: { estimatedTokenCount: 0, reason: "disabled" }, entries: input.entries };
  const providerMessages = buildProviderRequestMessages({
    entries: input.entries,
    applyCacheControl: false,
    useMidConversationSystem: input.useMidConversationSystem,
  }).messages;
  const result = maybeLocalMicrocompactMessages({
    config: input.config,
    lastAssistantCompletedAtMs: input.lastAssistantCompletedAtMs,
    messages: providerMessages,
    nowMs: input.nowMs,
    ...(input.sessionId
      ? {
          clearContent: createArchivedToolResultFolder(
            input.sessionId,
            providerMessages,
            protectedToolCallIds(input.entries),
          ),
        }
      : {}),
  });

  if (!result.payload) {
    return {
      decision: result.decision,
      entries: input.entries,
    };
  }

  const clearedToolCallIds = new Set<string>(result.payload.clearedToolCallIds);
  const replacements = new Map<string, FoldedResult>();
  for (const [index, original] of providerMessages.entries()) {
    const id = original.toolCallId;
    if (original.role !== "tool" || !id || !clearedToolCallIds.has(id)) continue;
    replacements.set(id, {
      content: cloneModelMessageContent(result.messages[index]!.content),
      contentHash:
        typeof original.content === "string" ? toolResultContentHash(original.content) : "",
    });
  }

  return {
    decision: result.decision,
    entries: applyMicrocompactContents(input.entries, replacements),
    payload: result.payload,
    archived: Array.from(replacements, ([toolCallId, { contentHash }]) => ({
      toolCallId,
      contentHash,
    })),
  };
}

export function restoreMicrocompactRuntimeEntries(input: {
  entries: readonly RuntimeMessageEntry[];
  batches: readonly ArchivedToolResultIdentity[][];
  sessionId: string;
  readFileState?: ReadFileStateMap;
}): readonly RuntimeMessageEntry[] {
  if (!input.batches.length) return input.entries;
  const replacements = new Map<string, FoldedResult>();
  const messages = buildProviderRequestMessages({
    entries: input.entries,
    applyCacheControl: false,
  }).messages;
  const toolMessages = new Map(
    messages.filter((msg) => msg.role === "tool").map((msg) => [msg.toolCallId, msg]),
  );
  const protectedCalls = protectedToolCallIds(input.entries);
  for (const batch of input.batches) {
    const fold = createArchivedToolResultFolder(input.sessionId, messages, protectedCalls);
    for (const { toolCallId, contentHash } of batch) {
      const original = toolMessages.get(toolCallId);
      // 已折叠、分支不匹配或原文有变化的结果保持当前内容，不能仅靠调用 ID 套用边界。
      if (
        !original ||
        replacements.has(toolCallId) ||
        typeof original.content !== "string" ||
        original.content.startsWith(ARCHIVED_TOOL_RESULT_PREFIX) ||
        toolResultContentHash(original.content) !== contentHash
      )
        continue;
      const content = fold(original);
      if (content !== undefined) replacements.set(toolCallId, { content, contentHash });
    }
  }
  if (!replacements.size) return input.entries;
  const entries = applyMicrocompactContents(input.entries, replacements);
  if (input.readFileState) {
    markFoldedReadRangesForReplay(input.readFileState, input.entries, entries, replacements);
  }
  return entries;
}

function applyMicrocompactContents(
  input: readonly RuntimeMessageEntry[],
  replacements: ReadonlyMap<string, FoldedResult>,
): RuntimeMessageEntry[] {
  const entries = [...input];
  let changedPrefix = false;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    if (isRuntimeAttachmentEntry(entry)) continue;
    if (changedPrefix && entry.message.role === "assistant" && entry.tokens) {
      // 清理改变了 usage 锚点之前的输入，旧 provider input 不能继续代表新工作集。
      entries[index] = { ...entry, tokens: invalidateRuntimeTokenUsage(entry.tokens) };
    }
    if (entry.message.role !== "tool" || !entry.message.toolCallId) continue;
    const replacement = replacements.get(entry.message.toolCallId);
    if (!replacement) continue;
    changedPrefix = true;
    // microcompact 只改被清理的 tool result；对该 entry 做 copy-on-write，
    // 避免为了保护 MessageHistory 的只读借用而深拷贝整段历史。
    const { readFile: _archivedRead, ...remaining } = entry;
    entries[index] = {
      ...remaining,
      ...(replacement.contentHash ? { archivedToolResultHash: replacement.contentHash } : {}),
      message: {
        ...entry.message,
        content: replacement.content,
      },
    };
  }

  return entries;
}

function protectedToolCallIds(entries: readonly RuntimeMessageEntry[]): Set<string> {
  return new Set(
    entries.flatMap((entry) =>
      entry.kind !== "attachment" && entry.protectToolResult && entry.message.toolCallId
        ? [entry.message.toolCallId]
        : [],
    ),
  );
}

function cloneRuntimeEntry(entry: RuntimeMessageEntry): RuntimeMessageEntry {
  return cloneRuntimeMessageEntry(entry);
}

function cloneCompactPreservedRuntimeEntry(entry: RuntimeMessageEntry): RuntimeMessageEntry {
  const cloned = cloneRuntimeEntry(entry);
  cloned.metadata = {
    // 未标记 user 本来就是用户输入；压缩补来源时曾降成 synthetic，造成实时与冷恢复的请求边界不一致。
    source:
      cloned.metadata?.source ??
      (cloned.kind !== "attachment" &&
      cloned.message.role === "user" &&
      !cloned.message.toolCallId &&
      !cloned.message.toolName
        ? "real_user"
        : "legacy_synthetic"),
    ...cloned.metadata,
    compactProvenance: "preserved_tail",
  };
  if (cloned.kind === "attachment" || cloned.message.role !== "assistant" || !cloned.tokens) {
    return cloned;
  }
  return {
    ...cloned,
    tokens: invalidateRuntimeTokenUsage(cloned.tokens),
  };
}
