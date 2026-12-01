import type { LCodeSessionCreateParams } from "@lcode/shared";
import {
  CompactTimelineStatus,
  isActiveCompactionBoundaryPart,
  selectActiveConversationBranch,
  type CompactionPart,
  type MessageId,
  type MessageInfo,
  type MessagePart,
  type MessageWithParts,
  type SessionInfo,
  type SessionStorePort,
} from "@lcode/contracts";

export const MIN_MESSAGES_FOR_NARROW_RESUME = 150;
const MAX_NARROW_LOAD_RATIO = 0.7;

export interface LoadedResumeMessages {
  readonly messages: MessageWithParts[];
  /** 是否为完整全量消息（含全部历史 part）；窄窗口加载为 false，不能直接交给需要全量消息的 V4 水合层。 */
  readonly isFullTranscript: boolean;
  /** 窄窗口实际从 `messagesByIds` 解码完整 part 的消息条数。 */
  readonly narrowLoadedCount?: number;
}

/**
 * 为长会话运行时冷恢复（`activateSessionForResume` / `resumeFromStore`）加载持久化消息。
 *
 * 根因：长会话在 Read-First 延迟激活或冷恢复时，过去无条件调用全量 `store.messages()` 解码数千条消息与
 * 数万个大体积 tool part（5,500+ 消息耗时 ~1s），随后 `resumeFromStore` 立即裁掉最后压缩边界前的历史，
 * 实际仅使用边界后的尾段消息与可选 `preservedSegment`。
 * 修复依据：利用已有轻量 `messageInfos` 与 0027 索引加速的 `readCompactionParts`，按与
 * `selectActiveSessionTranscript` 完全相同的分支与压缩边界规则，仅对最后生效压缩边界之后的尾段、
 * `preservedSegment` 区间以及处于 `started/retrying` 待收敛压缩记录通过 `messagesByIds` 解码完整 part；
 * 已被压缩的更早消息保留真实 `info` 与 `compaction` part，使 `mode`、`envInfo`、活跃分支、`readFileState`、
 * `recoverInterruptedCompactTimelines`、模型历史与 cache 统计与全量读取逐项等价。
 */
export async function loadPersistedMessagesForResume(
  store: SessionStorePort | undefined,
  session: Pick<SessionInfo, "id" | "revert" | "taskType">,
  options: { readonly minMessages?: number } = {},
): Promise<LoadedResumeMessages> {
  if (!store) return { messages: [], isFullTranscript: true };
  const readFull = async (): Promise<LoadedResumeMessages> => ({
    messages: await store.messages({ sessionID: session.id }),
    isFullTranscript: true,
  });

  if (
    session.taskType === "selection_side_chat" ||
    !store.messageInfos ||
    !store.messagesByIds ||
    !store.readCompactionParts
  ) {
    return readFull();
  }

  const [infos, rawCompactionParts] = await Promise.all([
    store.messageInfos({ sessionID: session.id }),
    store.readCompactionParts({ sessionID: session.id }),
  ]);
  if (infos.length === 0) return { messages: [], isFullTranscript: true };

  const minMessages = options.minMessages ?? MIN_MESSAGES_FOR_NARROW_RESUME;
  if (infos.length < minMessages) return readFull();

  // `readCompactionParts` 同时包含 timeline(context_compaction)，此处仅收集 `type === "compaction"`，
  // 与 `selectActiveSessionTranscript` / `recoverInterruptedCompactTimelines` 消费的 part 类型严格一致。
  const compactionPartsByMessageId = new Map<MessageId, CompactionPart[]>();
  for (const part of rawCompactionParts) {
    if (part.type !== "compaction") continue;
    const list = compactionPartsByMessageId.get(part.messageID);
    if (list) list.push(part);
    else compactionPartsByMessageId.set(part.messageID, [part]);
  }
  if (compactionPartsByMessageId.size === 0) return readFull();

  const revert = session.revert;
  const branchOptions = {
    branchCutAfterMessageId: revert?.branchCutAfterMessageID,
    rewindCreatedMessageId: revert?.createdMessageID,
    rewindKeptMessageIds: revert?.keptMessageIDs,
    rewindTargetMessageId: revert?.targetMessageID,
  };
  const baseInfos: readonly MessageInfo[] = branchOptions.branchCutAfterMessageId
    ? selectActiveConversationBranch(
        infos.map((info) => ({ info })),
        branchOptions,
      ).map((message) => message.info)
    : infos;

  const boundaryIndex = findLastActiveCompactionBoundaryIndex(
    baseInfos,
    compactionPartsByMessageId,
  );
  if (boundaryIndex < 0) return readFull();

  const neededIds = collectNeededResumeMessageIds(
    baseInfos,
    boundaryIndex,
    compactionPartsByMessageId,
  );
  if (neededIds.size >= Math.ceil(infos.length * MAX_NARROW_LOAD_RATIO)) {
    return readFull();
  }

  const loadedMessages = await store.messagesByIds({
    sessionID: session.id,
    messageIDs: [...neededIds],
  });
  const loadedById = new Map<MessageId, MessageWithParts>();
  for (const message of loadedMessages) {
    loadedById.set(message.info.id, message);
  }
  // 容错：若自定义/模拟 store 未返回全部目标消息，安全回退全量读取。
  if (loadedById.size < neededIds.size) return readFull();

  const messages: MessageWithParts[] = infos.map((info) => {
    const full = loadedById.get(info.id);
    if (full) return full;
    const compactionParts: MessagePart[] = compactionPartsByMessageId.get(info.id) ?? [];
    return { info, parts: compactionParts };
  });
  return {
    messages,
    isFullTranscript: false,
    narrowLoadedCount: loadedById.size,
  };
}

function findLastActiveCompactionBoundaryIndex(
  infos: readonly MessageInfo[],
  compactionPartsByMessageId: ReadonlyMap<MessageId, readonly CompactionPart[]>,
): number {
  for (let index = infos.length - 1; index >= 0; index -= 1) {
    const parts = compactionPartsByMessageId.get(infos[index]!.id);
    if (parts?.some(isActiveCompactionBoundaryPart)) return index;
  }
  return -1;
}

function collectNeededResumeMessageIds(
  baseInfos: readonly MessageInfo[],
  boundaryIndex: number,
  compactionPartsByMessageId: ReadonlyMap<MessageId, readonly CompactionPart[]>,
): Set<MessageId> {
  const neededIds = new Set<MessageId>();
  for (let index = boundaryIndex; index < baseInfos.length; index += 1) {
    neededIds.add(baseInfos[index]!.id);
  }

  const boundaryInfo = baseInfos[boundaryIndex]!;
  const boundaryPayload = compactionPartsByMessageId
    .get(boundaryInfo.id)
    ?.find((part) => Boolean(part.compactBoundary))?.compactBoundary;
  if (boundaryPayload?.preservedSegment) {
    const { headMessageId, tailMessageId } = boundaryPayload.preservedSegment;
    const head = baseInfos.findIndex((info) => info.id === headMessageId);
    const tail = baseInfos.findIndex((info) => info.id === tailMessageId);
    if (head >= 0 && tail >= head && tail < boundaryIndex) {
      for (let index = head; index <= tail; index += 1) {
        neededIds.add(baseInfos[index]!.id);
      }
    }
  }

  // 未收口的 started/retrying 压缩记录由 `recoverInterruptedCompactTimelines` 收敛，也纳入完整加载集合。
  for (const [messageId, parts] of compactionPartsByMessageId) {
    if (
      parts.some(
        (part) =>
          part.timelineStatus === CompactTimelineStatus.Started ||
          part.timelineStatus === CompactTimelineStatus.Retrying,
      )
    ) {
      neededIds.add(messageId);
    }
  }
  return neededIds;
}

export function derivePersistedSessionMode(
  messages: readonly MessageWithParts[],
): LCodeSessionCreateParams["mode"] | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const info = messages[index]?.info;
    if (info?.role === "assistant" && isLCodeSessionMode(info.mode)) return info.mode;
  }
  return undefined;
}

function isLCodeSessionMode(
  value: unknown,
): value is NonNullable<LCodeSessionCreateParams["mode"]> {
  return (
    value === "plan" ||
    value === "build" ||
    value === "edit" ||
    value === "yolo" ||
    value === "auto"
  );
}
