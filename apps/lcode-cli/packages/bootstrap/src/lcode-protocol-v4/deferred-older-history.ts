import type {
  MessageId,
  MessageInfo,
  MessageWithParts,
  TurnFileChangeSummary,
} from "@lcode/contracts";
import type { ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import { ProductProjection } from "./product-projection.js";
import type { HistoricalPrefixChunk } from "./product-projection-prefix.js";
import type { TurnModelBaseline } from "./product-projection-state.js";
import {
  synthesizeEventsFromMessages,
  type HydratedGoalVerificationEntry,
} from "./transcript-hydration.js";

/** 超过该活跃消息数时，冷只读会话启用尾窗分页冷加载。 */
export const TAIL_WINDOW_SPLIT_THRESHOLD_MESSAGES = 160;
/** 尾窗首屏至少解码的活跃消息条数（会继续向前对齐到 user 轮边界）。 */
export const TAIL_WINDOW_MIN_MESSAGES = 120;
/** 上滚分页每次按需加载的历史消息分块目标条数（同样对齐到 user 轮边界）。 */
export const OLDER_HISTORY_CHUNK_MESSAGES = 120;

const TERMINAL_PLAN_STATUSES: ReadonlySet<ToolCallRow["status"]> = new Set([
  "success",
  "error",
  "cancelled",
]);

function isRealUserTurnStart(info: MessageInfo): boolean {
  return (
    info.role === "user" &&
    !info.summary &&
    !info.metadata?.forkOrigin &&
    info.semantics?.origin !== "import"
  );
}

/**
 * 从 `endExclusive` 向前寻找至少覆盖 `minMessages` 条消息的 user 轮边界起点，
 * 保证永远不在单个对话轮次中间切分。若整段范围内找不到边界则返回 `0`（整段读取）。
 */
export function findUserTurnAlignedSplitIndex(
  infos: readonly MessageInfo[],
  endExclusive: number,
  minMessages: number,
): number {
  const clampedEnd = Math.min(infos.length, Math.max(0, endExclusive));
  if (clampedEnd <= minMessages) return 0;
  const target = clampedEnd - minMessages;
  for (let index = target; index >= 0; index -= 1) {
    if (isRealUserTurnStart(infos[index]!)) return index;
  }
  for (let index = target + 1; index < clampedEnd; index += 1) {
    if (isRealUserTurnStart(infos[index]!)) return index;
  }
  return 0;
}

/**
 * 从未物化的更早消息头中推导尾窗首轮前的 `lastTurnModel` 基线，
 * 确保尾窗首轮切模型时仍生成与全量重放一致的 `modelChange` 分隔行。
 */
export function extractTurnModelBaselineFromMessageInfos(
  olderInfos: readonly MessageInfo[],
): TurnModelBaseline {
  for (let index = olderInfos.length - 1; index >= 0; index -= 1) {
    const info = olderInfos[index]!;
    if (
      info.role === "assistant" &&
      !info.summary &&
      !info.metadata?.forkOrigin &&
      info.semantics?.origin !== "import" &&
      info.providerId &&
      info.modelId
    ) {
      return {
        kind: "known",
        provider: String(info.providerId),
        model: String(info.modelId),
        thought: info.reasoningLevel ?? "",
      };
    }
  }
  return { kind: "silentInitial" };
}

/**
 * 为未物化的更早历史预留严格充裕的 `rowId` 空间：每条消息与每个 part 均留出保守上界，
 * 使后续按块前插分配 `[1 .. tailRowIdBase - 1]` 恒满足单调递增且不碰撞。
 */
export function computeTailRowIdBase(olderMessageCount: number, totalPartCount: number): number {
  if (olderMessageCount <= 0) return 1;
  return Math.max(10_000, olderMessageCount * 6 + totalPartCount * 4 + 4_096);
}

function hasPlanMarkdown(row: ToolCallRow): boolean {
  if (row.input && typeof row.input === "object" && !Array.isArray(row.input)) {
    const plan = (row.input as { plan?: unknown }).plan;
    if (typeof plan === "string" && plan.trim().length > 0) return true;
  }
  if (!row.inputText.trim()) return false;
  try {
    const parsed: unknown = JSON.parse(row.inputText);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      typeof (parsed as { plan?: unknown }).plan === "string" &&
      (parsed as { plan: string }).plan.trim().length > 0
    );
  } catch {
    return false;
  }
}

export interface DeferredOlderHistoryController {
  hasRemaining(): boolean;
  estimatedRemainingRows(): number;
  loadNextChunk(maxFloorRowId: number): Promise<HistoricalPrefixChunk | null>;
  loadOlderPlans(): Promise<ToolCallRow[]>;
}

/**
 * 长会话尾窗冷加载的延迟前缀控制器。
 *
 * 根因：超长会话（13,684 行 / 3,367 消息）冷打开时全量解码 SQLite `part` 表与全量
 * `rehydrate` 占用了 1.1s+，但首屏只需最后 60 行尾窗。
 * 修复依据：冷只读订阅先只物化末尾对齐的 120 消息，剩余更早消息仅保留轻量 `MessageInfo`
 * 头列表；上滚 `rowsRange` 触及已加载头部时按 120 消息分块单飞解码并原地前插，`plans`
 * 查询仅按需捞取包含 `ExitPlanMode` 的消息，不阻塞首帧且保持桌面与手机回放语义一致。
 */
export function createDeferredOlderHistoryController(input: {
  sessionId: string;
  olderMessageInfos: readonly MessageInfo[];
  contextWindow?: number;
  fileChangeSummariesByMessageId?: ReadonlyMap<string, TurnFileChangeSummary>;
  goalVerificationEntries?: readonly HydratedGoalVerificationEntry[];
  loadMessagesByIds: (messageIDs: readonly MessageId[]) => Promise<MessageWithParts[]>;
  findPlanMessageIds?: () => Promise<MessageId[]>;
}): DeferredOlderHistoryController {
  let remainingCount = input.olderMessageInfos.length;
  const allOlderInfos = [...input.olderMessageInfos];
  const olderMessageIndexById = new Map(
    allOlderInfos.map((info, index) => [String(info.id), index]),
  );
  let inFlightChunk: Promise<HistoricalPrefixChunk | null> | null = null;
  // 延迟前缀列表在当前投影代内不可变：首次查得全部历史旧计划并记录其在 allOlderInfos 中的位置，
  // 后续上滑推进 remainingCount 时只按索引过滤，不再清空缓存重扫 SQLite。
  let cachedAllOlderPlans: readonly { messageIndex: number; row: ToolCallRow }[] | null = null;
  let inFlightPlans: Promise<readonly { messageIndex: number; row: ToolCallRow }[]> | null = null;

  const projectMessages = (
    messages: readonly MessageWithParts[],
    baseline: TurnModelBaseline,
  ): ProductProjection => {
    const turnIds = new Set(
      messages.flatMap((message) =>
        message.info.anchor?.turnId ? [String(message.info.anchor.turnId)] : [],
      ),
    );
    const goalEntries = (input.goalVerificationEntries ?? []).filter(
      (entry) => !entry.payload.anchorTurnId || turnIds.has(entry.payload.anchorTurnId),
    );
    const events = synthesizeEventsFromMessages(messages, {
      sessionId: input.sessionId,
      contextWindow: input.contextWindow,
      fileChangeSummariesByMessageId: input.fileChangeSummariesByMessageId,
      goalVerificationEntries: goalEntries,
    });
    const projection = new ProductProjection(input.sessionId, "older-chunk", {
      initialLastTurnModel: baseline,
    });
    projection.beginHydrationReplay();
    for (const event of events) {
      projection.applyHydrationEvent(event);
    }
    projection.completeHydrationReplay();
    return projection;
  };

  return {
    hasRemaining() {
      return remainingCount > 0;
    },
    estimatedRemainingRows() {
      return remainingCount > 0 ? Math.max(1, remainingCount * 2) : 0;
    },
    async loadNextChunk(maxFloorRowId: number): Promise<HistoricalPrefixChunk | null> {
      if (remainingCount <= 0) return null;
      if (inFlightChunk) return inFlightChunk;
      const flight = (async (): Promise<HistoricalPrefixChunk | null> => {
        if (remainingCount <= 0) return null;
        const endExclusive = remainingCount;
        const chunkStart = findUserTurnAlignedSplitIndex(
          allOlderInfos,
          endExclusive,
          OLDER_HISTORY_CHUNK_MESSAGES,
        );
        const chunkInfos = allOlderInfos.slice(chunkStart, endExclusive);
        const chunkIds = chunkInfos.map((info) => info.id);
        const loadedMessages = await input.loadMessagesByIds(chunkIds);
        const messageById = new Map(
          loadedMessages.map((message) => [String(message.info.id), message]),
        );
        const orderedMessages = chunkIds
          .map((id) => messageById.get(String(id)))
          .filter((message): message is MessageWithParts => message !== undefined);
        const baseline = extractTurnModelBaselineFromMessageInfos(
          allOlderInfos.slice(0, chunkStart),
        );
        const projected = projectMessages(orderedMessages, baseline);
        const rowCount = projected.getSnapshot().rows.window.length;
        // 保证严格递增：最旧块（chunkStart === 0）优先把首行锚定在 rowId=1，
        // 其余中间块紧贴当前 floor 下方连续分配，避免任意重叠或越界。
        const safeUpperBase = Math.max(1, maxFloorRowId - rowCount);
        const baseRowId =
          chunkStart === 0
            ? rowCount < maxFloorRowId
              ? 1
              : safeUpperBase
            : Math.max(2, safeUpperBase);
        const finalChunk = projected.extractHistoricalPrefixChunk(baseRowId);
        remainingCount = chunkStart;
        return finalChunk;
      })().finally(() => {
        if (inFlightChunk === flight) inFlightChunk = null;
      });
      inFlightChunk = flight;
      return flight;
    },
    async loadOlderPlans(): Promise<ToolCallRow[]> {
      if (remainingCount <= 0 || !input.findPlanMessageIds) return [];
      const selectRemaining = (
        entries: readonly { messageIndex: number; row: ToolCallRow }[],
      ): ToolCallRow[] =>
        entries.filter((entry) => entry.messageIndex < remainingCount).map((entry) => entry.row);
      if (cachedAllOlderPlans !== null) return selectRemaining(cachedAllOlderPlans);
      if (inFlightPlans) return selectRemaining(await inFlightPlans);
      const flight = (async (): Promise<readonly { messageIndex: number; row: ToolCallRow }[]> => {
        const candidateIds = (await input.findPlanMessageIds!()).filter((id) =>
          olderMessageIndexById.has(String(id)),
        );
        if (candidateIds.length === 0) {
          cachedAllOlderPlans = [];
          return cachedAllOlderPlans;
        }
        const messages = await input.loadMessagesByIds(candidateIds);
        const messageById = new Map(messages.map((message) => [String(message.info.id), message]));
        const orderedMessages = allOlderInfos
          .map((info) => messageById.get(String(info.id)))
          .filter((message): message is MessageWithParts => message !== undefined);
        const chunk = projectMessages(orderedMessages, {
          kind: "silentInitial",
        }).extractHistoricalPrefixChunk(1);
        const entries = chunk.rows
          .filter(
            (row): row is ToolCallRow =>
              row.kind === "toolCall" &&
              row.toolName === "ExitPlanMode" &&
              TERMINAL_PLAN_STATUSES.has(row.status) &&
              hasPlanMarkdown(row),
          )
          .map((row) => {
            const messageId = chunk.messageIdByRowId.get(row.rowId);
            const messageIndex =
              messageId !== undefined ? (olderMessageIndexById.get(messageId) ?? -1) : -1;
            return { messageIndex, row };
          });
        cachedAllOlderPlans = entries;
        return entries;
      })().finally(() => {
        if (inFlightPlans === flight) inFlightPlans = null;
      });
      inFlightPlans = flight;
      return selectRemaining(await flight);
    },
  };
}
