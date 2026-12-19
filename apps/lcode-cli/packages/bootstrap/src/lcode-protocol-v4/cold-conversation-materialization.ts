import {
  selectActiveConversationBranch,
  type MessageWithParts,
  type SessionEntryInfo,
  type SessionEvent,
  type SessionGoal,
} from "@lcode/contracts";

import {
  MUTED_MEMORY_RECALL_MAX_ITEMS,
  MUTED_MEMORY_RECALL_SESSION_ENTRY_TYPE,
  normalizeMutedMemoryFilename,
  type ConversationSnapshot,
} from "@lcode/shared/lcode-protocol-v4";

import {
  goalVerificationEntriesFromSessionEntries,
  type HydratedGoalVerificationEntry,
} from "./transcript-hydration.js";

export function mutedMemoryFilenamesFromSessionEntries(
  entries: readonly SessionEntryInfo[],
): string[] {
  let latest: SessionEntryInfo | undefined;
  let latestUpdated = -Infinity;
  for (const entry of entries) {
    if (entry.type !== MUTED_MEMORY_RECALL_SESSION_ENTRY_TYPE) continue;
    const updated = entry.time?.updated ?? entry.time?.created ?? 0;
    if (!latest || updated >= latestUpdated) {
      latest = entry;
      latestUpdated = updated;
    }
  }
  if (!latest?.data || typeof latest.data !== "object" || Array.isArray(latest.data)) return [];
  const raw = (latest.data as Record<string, unknown>).filenames;
  if (!Array.isArray(raw)) return [];
  const set = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const normalized = normalizeMutedMemoryFilename(item);
    if (!normalized) continue;
    set.add(normalized);
    if (set.size >= MUTED_MEMORY_RECALL_MAX_ITEMS) break;
  }
  return [...set].sort();
}

interface ConversationMaterializationSource {
  goalVerificationEntries: HydratedGoalVerificationEntry[];
  memoryEvents: SessionEvent[];
  mutedMemoryFilenames?: string[];
  persistedMessages: MessageWithParts[];
  messages: MessageWithParts[];
  /** shared_context 正文仍是 provider-only；这里只下发脱敏的 handover metadata。 */
  sharedContextImport?: ConversationSnapshot["sharedContextImport"];
  /** 只有成功读取 session_target 后才存在；显式 null 也是持久 authority。 */
  target?: SessionGoal | null;
}

interface PersistedConversationMaterializationStore {
  messages(input: { sessionID: import("@lcode/contracts").SessionId }): Promise<MessageWithParts[]>;
  readTarget(input: {
    sessionID: import("@lcode/contracts").SessionId;
  }): Promise<SessionGoal | null>;
  sessionEntries?(input: {
    sessionID: import("@lcode/contracts").SessionId;
    type?: string;
  }): Promise<SessionEntryInfo[]>;
}

/**
 * cold materialization 的单一持久事实入口。
 *
 * 旧 bridge 只读取全量 message/part，既没有读取 session.revert 来裁掉
 * 已回滚分支，也没有读取 session_target；结果 runtime resume / stable fork 已经使用
 * active branch，而刷新 projection 却会复活旧分支并把 goal 恢复成 null。
 */
export async function loadPersistedConversationMaterialization(input: {
  memoryEvents: readonly SessionEvent[];
  persistedMessages?: MessageWithParts[];
  session?: Pick<import("@lcode/contracts").SessionInfo, "title" | "revert"> | null;
  sessionId: string;
  store?: PersistedConversationMaterializationStore;
  workspaceEventsFromEntries?: (
    entries: readonly SessionEntryInfo[],
    memoryEvents: readonly SessionEvent[],
  ) => SessionEvent[];
}): Promise<ConversationMaterializationSource> {
  if (!input.store) {
    // 无 sessionStore 时旧 bridge 人工填 target:null，把“没有读取”误当成
    // “持久层明确清空”，进而压掉唯一的内存 TargetChanged 并强制 synthesized。
    return {
      goalVerificationEntries: [],
      memoryEvents: [...input.memoryEvents],
      persistedMessages: [],
      messages: [],
    };
  }
  const sessionID = input.sessionId as import("@lcode/contracts").SessionId;
  const { session } = input;
  const [allMessages, target, entries] = await Promise.all([
    input.persistedMessages ?? input.store.messages({ sessionID }),
    input.store.readTarget({ sessionID }),
    input.store.sessionEntries ? input.store.sessionEntries({ sessionID }) : Promise.resolve([]),
  ]);
  const messages = selectActiveConversationBranch(allMessages, {
    branchCutAfterMessageId: session?.revert?.branchCutAfterMessageID,
    rewindCreatedMessageId: session?.revert?.createdMessageID,
    rewindKeptMessageIds: session?.revert?.keptMessageIDs,
    rewindTargetMessageId: session?.revert?.targetMessageID,
  });
  const sharedContextMessage = messages.find(
    (message) =>
      message.info.role === "user" &&
      message.info.source === "shared_context" &&
      message.info.semantics?.origin === "import" &&
      message.info.semantics?.kind === "shared_context",
  );
  const sharedContextEntry = entries.find((entry) => entry.type === "v4/shared_context_import");
  const sharedContextData =
    sharedContextEntry?.data && typeof sharedContextEntry.data === "object"
      ? (sharedContextEntry.data as Record<string, unknown>)
      : undefined;
  const contextId =
    typeof sharedContextData?.contextId === "string" ? sharedContextData.contextId : undefined;
  const shareUrl =
    typeof sharedContextData?.shareUrl === "string" ? sharedContextData.shareUrl : undefined;
  const status = sharedContextData?.status;
  const sharedContextImport =
    sharedContextMessage && session?.title?.trim()
      ? contextId &&
        shareUrl &&
        ["pending", "reserved", "attached", "discarded"].includes(String(status))
        ? {
            contextId,
            title: session.title.trim(),
            shareUrl,
            status: status as "pending" | "reserved" | "attached" | "discarded",
          }
        : { title: session.title.trim() }
      : undefined;
  const mutedMemoryFilenames = mutedMemoryFilenamesFromSessionEntries(entries);
  return {
    goalVerificationEntries: goalVerificationEntriesFromSessionEntries(entries),
    memoryEvents: input.workspaceEventsFromEntries?.(entries, input.memoryEvents) ?? [
      ...input.memoryEvents,
    ],
    ...(mutedMemoryFilenames.length > 0 ? { mutedMemoryFilenames } : {}),
    persistedMessages: allMessages,
    messages,
    ...(sharedContextImport ? { sharedContextImport } : {}),
    target,
  };
}
