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
  cloneRuntimeMessageEntry,
  invalidateRuntimeTokenUsage,
  isRuntimeAttachmentEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import { buildProviderRequestMessages } from "./provider-request-messages.js";
import {
  createArchivedToolResultFolder,
  createArchivedToolResultIndex,
} from "../../compact/tool-result-folding.js";
import {
  ARCHIVED_TOOL_RESULT_PREFIX,
  toolResultContentHash,
  type ArchivedToolResultIdentity,
} from "../../compact/tool-result-reference.js";
import { markFoldedReadRangesForReplay } from "./compact-post-reminders.js";
import type { ReadFileStateMap } from "../../tool/types.js";
import { replaceArchiveEntries } from "./archive-projection.js";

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
  const { messages: providerMessages, sourceEntries } = buildProviderRequestMessages({
    entries: input.entries,
    applyCacheControl: false,
    useMidConversationSystem: input.useMidConversationSystem,
  });
  let folder: ReturnType<typeof createArchivedToolResultFolder> | undefined;
  const sessionId = input.sessionId;
  const result = maybeLocalMicrocompactMessages({
    config: input.config,
    lastAssistantCompletedAtMs: input.lastAssistantCompletedAtMs,
    messages: providerMessages,
    nowMs: input.nowMs,
    ...(sessionId
      ? {
          // 未触发折叠时，跳过受保护条目和调用索引的历史扫描。
          clearContent: (message: (typeof providerMessages)[number]) =>
            (folder ??= createArchivedToolResultFolder(
              sessionId,
              providerMessages,
              protectedToolCallIds(input.entries),
            ))(message),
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
  const replacements = new Map<number, RuntimeMessageEntry>();
  const positions = new Map(input.entries.map((entry, index) => [entry, index]));
  const archived: ArchivedToolResultIdentity[] = [];
  for (const [index, original] of providerMessages.entries()) {
    const id = original.toolCallId;
    const entry = sourceEntries[index];
    const position = entry && positions.get(entry);
    const content = result.messages[index]?.content;
    if (
      original.role !== "tool" ||
      !id ||
      !clearedToolCallIds.has(id) ||
      !entry ||
      isRuntimeAttachmentEntry(entry) ||
      position === undefined ||
      typeof original.content !== "string" ||
      typeof content !== "string"
    )
      continue;
    const contentHash = toolResultContentHash(original.content);
    replacements.set(position, foldedEntry(entry, content, contentHash));
    archived.push({ toolCallId: id, contentHash });
  }
  return {
    decision: result.decision,
    entries: replaceArchiveEntries(input.entries, replacements),
    payload: result.payload,
    archived,
  };
}

export function restoreMicrocompactRuntimeEntries(input: {
  applyArchives?: boolean;
  entries: readonly RuntimeMessageEntry[];
  batches: readonly ArchivedToolResultIdentity[][];
  sessionId: string;
  readFileState?: ReadFileStateMap;
  workspaceReadStates?: ReadonlyMap<string, ReadFileStateMap>;
}): readonly RuntimeMessageEntry[] {
  if (!input.batches.length) return input.entries;
  const wanted = new Set(
    input.batches.flatMap((batch) => batch.map(({ toolCallId }) => toolCallId)),
  );
  const { messages, sourceEntries } = buildProviderRequestMessages({
    entries: input.entries,
    applyCacheControl: false,
  });
  const positions = new Map(input.entries.map((entry, index) => [entry, index]));
  type Match = {
    index: number;
    entry: Exclude<RuntimeMessageEntry, { kind: "attachment" }>;
    message: (typeof messages)[number];
  };
  const matches = new Map<string, Map<string, Match | null>>();
  for (const [index, message] of messages.entries()) {
    const entry = sourceEntries[index];
    const position = entry && positions.get(entry);
    const id = message.toolCallId;
    if (
      message.role !== "tool" ||
      !id ||
      !wanted.has(id) ||
      !entry ||
      isRuntimeAttachmentEntry(entry) ||
      position === undefined ||
      typeof message.content !== "string" ||
      message.content.startsWith(ARCHIVED_TOOL_RESULT_PREFIX)
    )
      continue;
    const hash = toolResultContentHash(message.content);
    let byHash = matches.get(id);
    if (!byHash) matches.set(id, (byHash = new Map()));
    // 后续调用可以重用 ID，只有原文身份仍有歧义时才放弃折叠。
    byHash.set(hash, byHash.has(hash) ? null : { index: position, entry, message });
  }

  const createFolder =
    input.applyArchives === false ? undefined : createArchivedToolResultIndex(messages);
  const replacements = new Map<number, RuntimeMessageEntry>();
  const foldedCallIds = new Set<string>();
  for (const batch of input.batches) {
    const fold = createFolder?.(input.sessionId, undefined, true);
    for (const { toolCallId, contentHash } of batch) {
      const match = matches.get(toolCallId)?.get(contentHash);
      if (!match || match.entry.protectToolResult || replacements.has(match.index)) continue;
      if (!fold) {
        // 篇幅较大的原文已经核对过哈希。记录其表示，让重开后的用量能验证原文前缀。
        if (match.entry.restoredArchivedToolResultHash !== contentHash)
          replacements.set(match.index, {
            ...match.entry,
            restoredArchivedToolResultHash: contentHash,
          });
        continue;
      }
      const content = fold(match.message);
      if (content === undefined) continue;
      replacements.set(match.index, foldedEntry(match.entry, content, contentHash));
      foldedCallIds.add(toolCallId);
    }
  }
  const entries = replaceArchiveEntries(input.entries, replacements, true);
  if (entries !== input.entries && input.readFileState) {
    if (input.workspaceReadStates) {
      for (const [key, state] of input.workspaceReadStates)
        markFoldedReadRangesForReplay(
          state,
          input.entries,
          entries,
          foldedCallIds,
          key,
          state === input.readFileState,
        );
    } else
      markFoldedReadRangesForReplay(input.readFileState, input.entries, entries, foldedCallIds);
  }
  return entries;
}

function foldedEntry(
  entry: Exclude<RuntimeMessageEntry, { kind: "attachment" }>,
  content: string,
  contentHash: string,
): RuntimeMessageEntry {
  const { readFile: _archivedRead, restoredArchivedToolResultHash: _restoredHash, ...rest } = entry;
  return { ...rest, archivedToolResultHash: contentHash, message: { ...entry.message, content } };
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
