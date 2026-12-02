import {
  SESSION_ENTRY_TARGET_COMPLETION_VERIFICATION,
  type MessageId,
  type MessageInfo,
  type MessageWithParts,
  type SessionStorePort,
  type StableForkGoalBoundaryMetadata,
} from "@lcode/contracts";
import { isConversationRealUserTurnStarter } from "@lcode/shared";
import type { StableForkTarget } from "@lcode/shared/lcode-protocol-v4";
import type { V4StableForkTargetResolution } from "./commands/types.js";
import type { StableForkCandidate } from "./product-projection.js";

function idsAreOrdered(
  infos: readonly MessageInfo[],
  orderedMessageIds: readonly string[],
  boundaryMessageId: string,
): boolean {
  if (
    orderedMessageIds.length === 0 ||
    orderedMessageIds.at(-1) !== boundaryMessageId ||
    new Set(orderedMessageIds).size !== orderedMessageIds.length
  ) {
    return false;
  }
  const indexById = new Map(infos.map((info, index) => [String(info.id), index]));
  let previous = -1;
  for (const messageId of orderedMessageIds) {
    const index = indexById.get(messageId);
    if (index === undefined || index <= previous) return false;
    previous = index;
  }
  return true;
}

function persistedTarget(
  infos: readonly MessageInfo[],
  candidate: StableForkCandidate,
):
  | { goalBoundary?: StableForkGoalBoundaryMetadata; target: StableForkTarget }
  | null
  | "ambiguous" {
  const boundary = infos.find((info) => String(info.id) === candidate.boundaryMessageId);
  const anchor = boundary?.anchor;
  if (
    !anchor ||
    (!anchor.productTurnId && !anchor.orderedMessageIds && !anchor.boundaryMessageId)
  ) {
    return null;
  }
  if (
    (anchor.productTurnId !== undefined && anchor.productTurnId !== candidate.productTurnId) ||
    anchor.boundaryMessageId !== candidate.boundaryMessageId ||
    !anchor.orderedMessageIds ||
    !idsAreOrdered(infos, anchor.orderedMessageIds, candidate.boundaryMessageId)
  ) {
    return "ambiguous";
  }
  return {
    target: {
      productTurnId: anchor.productTurnId ?? candidate.productTurnId,
      transcriptTurnId: String(anchor.turnId ?? candidate.transcriptTurnId),
      orderedMessageIds: anchor.orderedMessageIds.map(String),
      boundaryMessageId: anchor.boundaryMessageId,
    },
    ...(anchor.goalBoundary ? { goalBoundary: anchor.goalBoundary } : {}),
  };
}

/**
 * projection 已证明 product turn 成功且 row 是轮尾 completed assistant；这里再以
 * transcript 顺序固定 raw user/assistant/tool message 边界。历史数据只有 parent/user
 * 边界唯一时才 fallback，随后把 anchor 惰性补写，后续重试固定使用同一组 id。
 *
 * 根因：长会话仅做 fork 边界解析却读取全表 parts 会带来 ~741ms 解码与数十 MB 临时内存。
 * 修复依据：支持传入仅含元数据的 `messageInfos`，仅在历史未落锚点且存在嵌套 user 消息时按 ID 加载极少量 parts。
 */
export async function resolveStableForkTargetFromTranscript(options: {
  candidate: StableForkCandidate;
  messages?: readonly MessageWithParts[];
  messageInfos?: readonly MessageInfo[];
  store: SessionStorePort;
}): Promise<V4StableForkTargetResolution> {
  const infos: readonly MessageInfo[] =
    options.messageInfos ?? (options.messages ?? []).map((message) => message.info);
  const persisted = persistedTarget(infos, options.candidate);
  if (persisted === "ambiguous") {
    return { ok: false, reasonCode: "guard.forkTargetAmbiguous" };
  }
  if (persisted) {
    const goalBoundary =
      persisted.goalBoundary ??
      (await legacyGoalBoundary(options.store, infos, persisted.target.boundaryMessageId));
    if (!goalBoundary) return { ok: false, reasonCode: "guard.forkTargetAmbiguous" };
    const boundary = infos.find((info) => String(info.id) === persisted.target.boundaryMessageId);
    if (!persisted.goalBoundary || boundary?.anchor?.productTurnId === undefined) {
      await persistResolvedAnchor(options.store, infos, persisted.target, goalBoundary);
    }
    return { ok: true, target: persisted.target, goalBoundary };
  }

  const boundaryIndex = infos.findIndex(
    (info) => String(info.id) === options.candidate.boundaryMessageId,
  );
  const boundary = infos[boundaryIndex];
  if (boundaryIndex < 0 || boundary?.role !== "assistant" || boundary.error) {
    return { ok: false, reasonCode: "guard.forkTargetAmbiguous" };
  }
  const boundaryParentId = boundary.parentID;

  let startIndex = options.candidate.startMessageId
    ? infos.findIndex((info) => String(info.id) === options.candidate.startMessageId)
    : -1;
  if (startIndex < 0) {
    startIndex = infos.findIndex((info) => String(info.id) === String(boundaryParentId));
  }
  if (startIndex < 0 || startIndex > boundaryIndex) {
    return { ok: false, reasonCode: "guard.forkTargetAmbiguous" };
  }
  const start = infos[startIndex];
  if (!start || start.role !== "user") {
    return { ok: false, reasonCode: "guard.forkTargetAmbiguous" };
  }
  const nestedRealUser = await hasNestedRealUserTurnStarter({
    boundary,
    infos,
    messages: options.messages,
    startIndex,
    boundaryIndex,
    store: options.store,
  });
  if (nestedRealUser) {
    return { ok: false, reasonCode: "guard.forkTargetAmbiguous" };
  }

  const orderedMessageIds = infos
    .slice(startIndex, boundaryIndex + 1)
    .map((info) => String(info.id));
  const target: StableForkTarget = {
    productTurnId: options.candidate.productTurnId,
    transcriptTurnId: String(boundary.anchor?.turnId ?? options.candidate.transcriptTurnId),
    orderedMessageIds,
    boundaryMessageId: options.candidate.boundaryMessageId,
  };
  const goalBoundary = await legacyGoalBoundary(options.store, infos, target.boundaryMessageId);
  if (!goalBoundary) return { ok: false, reasonCode: "guard.forkTargetAmbiguous" };
  await persistResolvedAnchor(options.store, infos, target, goalBoundary);
  return { ok: true, target, goalBoundary };
}

async function hasNestedRealUserTurnStarter(options: {
  boundary: MessageInfo;
  infos: readonly MessageInfo[];
  messages?: readonly MessageWithParts[];
  startIndex: number;
  boundaryIndex: number;
  store: SessionStorePort;
}): Promise<boolean> {
  if (options.messages) {
    return options.messages
      .slice(options.startIndex + 1, options.boundaryIndex + 1)
      .some((message) => isConversationRealUserTurnStarter(message));
  }
  const candidateUserIds = options.infos
    .slice(options.startIndex + 1, options.boundaryIndex + 1)
    .filter((info) => info.role === "user")
    .map((info) => info.id);
  if (candidateUserIds.length === 0) return false;
  const loaded = options.store.messagesByIds
    ? await options.store.messagesByIds({
        sessionID: options.boundary.sessionID,
        messageIDs: candidateUserIds,
      })
    : (
        await Promise.all(
          candidateUserIds.map((messageID) =>
            options.store.messageWithParts({
              sessionID: options.boundary.sessionID,
              messageID,
            }),
          ),
        )
      ).filter((message): message is MessageWithParts => message !== null);
  return loaded.some((message) => isConversationRealUserTurnStarter(message));
}

async function legacyGoalBoundary(
  store: SessionStorePort,
  infos: readonly MessageInfo[],
  boundaryMessageId: string,
): Promise<StableForkGoalBoundaryMetadata | null> {
  const boundary = infos.find((info) => String(info.id) === boundaryMessageId);
  if (!boundary) return null;
  // Legacy transcript 没有 fork 点 goal 版本；parent 当前仍有 target 时不能把未来状态
  // 冒充历史。无 current target 且无 verifier ledger 才可无歧义降级为 explicit none。
  if (await store.readTarget({ sessionID: boundary.sessionID })) return null;
  if (!store.sessionEntries) return { kind: "none" };
  const entries = await store.sessionEntries({
    sessionID: boundary.sessionID,
    type: SESSION_ENTRY_TARGET_COMPLETION_VERIFICATION,
  });
  return entries.length === 0 ? { kind: "none" } : null;
}

async function persistResolvedAnchor(
  store: SessionStorePort,
  infos: readonly MessageInfo[],
  target: StableForkTarget,
  goalBoundary: StableForkGoalBoundaryMetadata,
): Promise<void> {
  const boundary = infos.find((info) => String(info.id) === target.boundaryMessageId);
  if (!boundary) return;
  await store.saveMessage({
    ...boundary,
    anchor: {
      ...boundary.anchor,
      productTurnId: target.productTurnId,
      orderedMessageIds: target.orderedMessageIds as MessageId[],
      boundaryMessageId: target.boundaryMessageId as MessageId,
      goalBoundary,
    },
  });
}
