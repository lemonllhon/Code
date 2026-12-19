import {
  selectActiveConversationBranch,
  type MessageId,
  type MessageInfo,
  type MessagePart,
  type MessageWithParts,
  type SessionEntryInfo,
  type SessionEvent,
  type SessionGoal,
  type SessionId,
  type SessionInfo,
  type SessionStorePort,
} from "@lcode/contracts";
import type { ConversationSnapshot } from "@lcode/shared/lcode-protocol-v4";
import {
  TAIL_WINDOW_MIN_MESSAGES,
  TAIL_WINDOW_SPLIT_THRESHOLD_MESSAGES,
  computeTailRowIdBase,
  createDeferredOlderHistoryController,
  extractTurnModelBaselineFromMessageInfos,
  findUserTurnAlignedSplitIndex,
  type DeferredOlderHistoryController,
} from "../lcode-protocol-v4/deferred-older-history.js";
import type { TurnFileChangeSummary } from "@lcode/contracts";
import type { TurnModelBaseline } from "../lcode-protocol-v4/product-projection-state.js";
import {
  goalVerificationEntriesFromSessionEntries,
  type HydratedGoalVerificationEntry,
} from "../lcode-protocol-v4/transcript-hydration.js";
import { mutedMemoryFilenamesFromSessionEntries } from "../lcode-protocol-v4/cold-conversation-materialization.js";

export interface TailColdMaterializationResult {
  readonly isTailWindow: boolean;
  readonly goalVerificationEntries: HydratedGoalVerificationEntry[];
  readonly memoryEvents: SessionEvent[];
  readonly mutedMemoryFilenames?: string[];
  /** 全活跃分支消息视图（旧段仅含 message.info + compaction parts，尾窗含完整 parts）。 */
  readonly metadataMessages: MessageWithParts[];
  /** 首帧投影用消息（尾窗模式下仅末尾对齐分块，非尾窗模式下为全部活跃消息）。 */
  readonly projectionMessages: MessageWithParts[];
  /** 仅非尾窗模式使用，供既有全量 subagent seed 口径兼容。 */
  readonly persistedMessages: MessageWithParts[];
  readonly olderMessageInfos: MessageInfo[];
  readonly initialRowIdOffset?: number;
  readonly initialLastTurnModel?: TurnModelBaseline;
  readonly sharedContextImport?: ConversationSnapshot["sharedContextImport"];
  readonly target: SessionGoal | null;
}

function buildSharedContextImport(
  activeInfos: readonly MessageInfo[],
  entries: readonly SessionEntryInfo[],
  session?: Pick<SessionInfo, "title"> | null,
): ConversationSnapshot["sharedContextImport"] | undefined {
  const sharedContextMessage = activeInfos.find(
    (info) =>
      info.role === "user" &&
      info.source === "shared_context" &&
      info.semantics?.origin === "import" &&
      info.semantics?.kind === "shared_context",
  );
  if (!sharedContextMessage || !session?.title?.trim()) return undefined;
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
  return contextId &&
    shareUrl &&
    ["pending", "reserved", "attached", "discarded"].includes(String(status))
    ? {
        contextId,
        title: session.title.trim(),
        shareUrl,
        status: status as "pending" | "reserved" | "attached" | "discarded",
      }
    : { title: session.title.trim() };
}

function orderLoadedMessages(
  infos: readonly MessageInfo[],
  loaded: readonly MessageWithParts[],
): MessageWithParts[] {
  const byId = new Map(loaded.map((message) => [String(message.info.id), message]));
  const ordered: MessageWithParts[] = [];
  for (const info of infos) {
    const message = byId.get(String(info.id));
    if (message) ordered.push(message);
  }
  return ordered;
}

/**
 * 冷只读会话的尾窗 SQLite 物化路径。
 * 仅在无 live runtime、无实时内存事件、非 selection_side_chat 且 store 支持轻量
 * `messageInfos / messagesByIds / countParts` 时启用；否则返回 `null` 回落既有全量物化。
 */
export async function tryLoadTailWindowColdMaterialization(input: {
  sessionId: string;
  session?: Pick<SessionInfo, "title" | "revert" | "taskType"> | null;
  memoryEvents: readonly SessionEvent[];
  store?: SessionStorePort;
  workspaceEventsFromEntries?: (
    entries: readonly SessionEntryInfo[],
    memoryEvents: readonly SessionEvent[],
  ) => SessionEvent[];
}): Promise<TailColdMaterializationResult | null> {
  const { store } = input;
  if (
    !store?.messageInfos ||
    !store.messagesByIds ||
    !store.countParts ||
    input.session?.taskType === "selection_side_chat"
  ) {
    return null;
  }

  const sessionID = input.sessionId as SessionId;
  const [allInfos, target, entries, totalPartCount, compactionParts] = await Promise.all([
    store.messageInfos({ sessionID }),
    store.readTarget({ sessionID }),
    store.sessionEntries ? store.sessionEntries({ sessionID }) : Promise.resolve([]),
    store.countParts({ sessionID }),
    store.readCompactionParts ? store.readCompactionParts({ sessionID }) : Promise.resolve([]),
  ]);

  const activeInfos = selectActiveConversationBranch(
    allInfos.map((info) => ({ info })),
    {
      branchCutAfterMessageId: input.session?.revert?.branchCutAfterMessageID,
      rewindCreatedMessageId: input.session?.revert?.createdMessageID,
      rewindKeptMessageIds: input.session?.revert?.keptMessageIDs,
      rewindTargetMessageId: input.session?.revert?.targetMessageID,
    },
  ).map((entry) => entry.info);

  const splitIndex =
    activeInfos.length > TAIL_WINDOW_SPLIT_THRESHOLD_MESSAGES
      ? findUserTurnAlignedSplitIndex(activeInfos, activeInfos.length, TAIL_WINDOW_MIN_MESSAGES)
      : 0;

  const sharedContextImport = buildSharedContextImport(activeInfos, entries, input.session);
  const goalVerificationEntries = goalVerificationEntriesFromSessionEntries(entries);
  const mutedMemoryFilenames = mutedMemoryFilenamesFromSessionEntries(entries);
  const memoryEvents = input.workspaceEventsFromEntries?.(entries, input.memoryEvents) ?? [
    ...input.memoryEvents,
  ];

  if (splitIndex <= 0) {
    // 常规短/中会话或单轮超大 turn：直接一次性取全量，避免多余分块开销。
    const loadedAll = await store.messagesByIds({
      sessionID,
      messageIDs: allInfos.map((info) => info.id as MessageId),
    });
    const persistedMessages = orderLoadedMessages(allInfos, loadedAll);
    const activeSet = new Set(activeInfos.map((info) => String(info.id)));
    const activeMessages = persistedMessages.filter((message) =>
      activeSet.has(String(message.info.id)),
    );
    return {
      isTailWindow: false,
      goalVerificationEntries,
      memoryEvents,
      ...(mutedMemoryFilenames.length > 0 ? { mutedMemoryFilenames } : {}),
      metadataMessages: activeMessages,
      projectionMessages: activeMessages,
      persistedMessages,
      olderMessageInfos: [],
      ...(sharedContextImport ? { sharedContextImport } : {}),
      target,
    };
  }

  const olderMessageInfos = activeInfos.slice(0, splitIndex);
  const tailInfos = activeInfos.slice(splitIndex);
  const loadedTail = await store.messagesByIds({
    sessionID,
    messageIDs: tailInfos.map((info) => info.id as MessageId),
  });
  const tailMessages = orderLoadedMessages(tailInfos, loadedTail);

  const compactionPartsByMessageId = new Map<string, MessagePart[]>();
  for (const part of compactionParts) {
    const key = String(part.messageID);
    const list = compactionPartsByMessageId.get(key) ?? [];
    list.push(part);
    compactionPartsByMessageId.set(key, list);
  }
  const olderMetadataMessages: MessageWithParts[] = olderMessageInfos.map((info) => ({
    info,
    parts: compactionPartsByMessageId.get(String(info.id)) ?? [],
  }));

  return {
    isTailWindow: true,
    goalVerificationEntries,
    memoryEvents,
    ...(mutedMemoryFilenames.length > 0 ? { mutedMemoryFilenames } : {}),
    metadataMessages: [...olderMetadataMessages, ...tailMessages],
    projectionMessages: tailMessages,
    persistedMessages: tailMessages,
    olderMessageInfos,
    initialRowIdOffset: computeTailRowIdBase(olderMessageInfos.length, totalPartCount),
    initialLastTurnModel: extractTurnModelBaselineFromMessageInfos(olderMessageInfos),
    ...(sharedContextImport ? { sharedContextImport } : {}),
    target,
  };
}

export function buildDeferredOlderHistory(input: {
  tailMaterialized: TailColdMaterializationResult | null;
  store?: SessionStorePort;
  sessionId: string;
  contextWindow?: number;
  fileChangeSummariesByMessageId: ReadonlyMap<string, TurnFileChangeSummary>;
}): DeferredOlderHistoryController | null {
  const { tailMaterialized, store, sessionId } = input;
  if (
    !tailMaterialized?.isTailWindow ||
    tailMaterialized.olderMessageInfos.length === 0 ||
    !store?.messagesByIds
  ) {
    return null;
  }
  return createDeferredOlderHistoryController({
    contextWindow: input.contextWindow,
    fileChangeSummariesByMessageId: input.fileChangeSummariesByMessageId,
    ...(store.findMessageIdsWithToolName
      ? {
          findPlanMessageIds: () =>
            store.findMessageIdsWithToolName!({
              sessionID: sessionId as SessionId,
              toolName: "ExitPlanMode",
            }),
        }
      : {}),
    goalVerificationEntries: tailMaterialized.goalVerificationEntries,
    loadMessagesByIds: (messageIDs) =>
      store.messagesByIds!({ sessionID: sessionId as SessionId, messageIDs }),
    olderMessageInfos: tailMaterialized.olderMessageInfos,
    sessionId,
  });
}
