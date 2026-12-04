import type { AssistantTextRow } from "@lcode/shared/lcode-protocol-v4";
import type { ConversationTurnFlowItem } from "./conversationTurnFlowItems.js";

export interface FoldedLiveTailHighWaterState {
  scopeKey: string;
  widthPx: number;
  highWaterPx: number;
}

export interface FoldedLiveTailMeasurement {
  scopeKey: string;
  active: boolean;
  widthPx: number;
  heightPx: number;
}

export const EMPTY_FOLDED_LIVE_TAIL_HIGH_WATER: FoldedLiveTailHighWaterState = {
  scopeKey: "",
  widthPx: 0,
  highWaterPx: 0,
};

function normalizePx(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.ceil(value) : 0;
}

/**
 * 计算折叠运行态实时尾部的单轮单调高水位。
 *
 * 根因：运行中最新过程旁白（1/2/3 行切换）、流式旁白期间底部进展行暂隐以及 Bash 末行输出
 * 显隐会让尾部高度反复回缩，贴底跟随态下浏览器回夹 scrollHeight 会连带整页历史消息上下跳动。
 * 修复依据：
 * 1. 同一运行 work segment 且容器宽度未变（<= 1px）时，高水位只升不降；
 * 2. 窗口缩放/分屏导致容器宽度变化（> 1px）时按新宽度重测，避免窄屏旧高水位残留；
 * 3. 整轮结束、展开历史或切换 segment 时立即归零释放，不留多余空白。
 */
export function advanceFoldedLiveTailHighWater(
  current: FoldedLiveTailHighWaterState,
  measurement: FoldedLiveTailMeasurement,
): FoldedLiveTailHighWaterState {
  if (!measurement.active) {
    return current.highWaterPx === 0 &&
      current.widthPx === 0 &&
      current.scopeKey === measurement.scopeKey
      ? current
      : { scopeKey: measurement.scopeKey, widthPx: 0, highWaterPx: 0 };
  }

  const widthPx = normalizePx(measurement.widthPx);
  const heightPx = normalizePx(measurement.heightPx);

  if (current.scopeKey !== measurement.scopeKey) {
    return { scopeKey: measurement.scopeKey, widthPx, highWaterPx: heightPx };
  }

  if (current.widthPx > 0 && widthPx > 0 && Math.abs(widthPx - current.widthPx) > 1) {
    return { scopeKey: measurement.scopeKey, widthPx, highWaterPx: heightPx };
  }

  const nextWidthPx = widthPx > 0 ? widthPx : current.widthPx;
  const nextHighWaterPx = Math.max(current.highWaterPx, heightPx);
  if (nextWidthPx === current.widthPx && nextHighWaterPx === current.highWaterPx) {
    return current;
  }
  return {
    scopeKey: measurement.scopeKey,
    widthPx: nextWidthPx,
    highWaterPx: nextHighWaterPx,
  };
}

/**
 * 判定折叠运行态的最新过程旁白是否应并入底部统一高水位尾部容器。
 * 当历史区之后不存在外置可见正文/工作流项时，将旁白与实时进展行合入同一高水位容器，
 * 使 1/2/3 行旁白替换、进展行暂隐与 Bash 末行输出显隐共用单一不回缩高度基准。
 */
export function shouldHoistFoldedTextToLiveTail(
  flowItems: readonly ConversationTurnFlowItem[],
  foldedText: AssistantTextRow | undefined,
  active: boolean,
): boolean {
  if (!active || !foldedText) return false;
  let lastHistoryIndex = -1;
  let containsFoldedText = false;
  for (let index = 0; index < flowItems.length; index += 1) {
    const item = flowItems[index]!;
    if (item.kind === "assistantHistory") {
      lastHistoryIndex = index;
      if (item.rows.includes(foldedText)) containsFoldedText = true;
    } else if (item.kind === "cuaGroup" && item.flowKind === "assistantHistory") {
      lastHistoryIndex = index;
    }
  }
  return containsFoldedText && lastHistoryIndex === flowItems.length - 1;
}

/** 选取折叠运行态最新非空过程旁白，过滤新开 text_start 的空壳行避免闪烁清空。 */
export function resolveFoldedLiveTailState(
  segment: {
    workStatus?: { state: string };
    overview?: unknown;
    assistantHistoryRows: readonly { kind: string; text?: string }[];
    flowItems: readonly ConversationTurnFlowItem[];
  },
  open: boolean,
  reviewing: boolean,
): {
  foldedText: AssistantTextRow | undefined;
  active: boolean;
  hoistFoldedText: boolean;
} {
  const running = segment.workStatus?.state === "running";
  const foldedText =
    running && Boolean(segment.overview) && !reviewing
      ? (segment.assistantHistoryRows.findLast(
          (row): row is AssistantTextRow =>
            row.kind === "assistantText" &&
            typeof row.text === "string" &&
            row.text.trim().length > 0,
        ) as AssistantTextRow | undefined)
      : undefined;
  const active = running && !open && !reviewing;
  return {
    foldedText,
    active,
    hoistFoldedText: shouldHoistFoldedTextToLiveTail(segment.flowItems, foldedText, active),
  };
}
