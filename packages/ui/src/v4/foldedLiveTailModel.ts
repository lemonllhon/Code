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

export const FOLDED_NARRATION_OVERFLOW_EPSILON_PX = 1;
export const FOLDED_NARRATION_STREAM_FOLLOW_TAU_MS = 140;
export const FOLDED_NARRATION_STREAM_SETTLE_EPSILON_PX = 0.5;
export const FOLDED_NARRATION_ROLL_SPEED_PX_PER_SEC = 22;
export const FOLDED_NARRATION_HOLD_TOP_MS = 1_100;
export const FOLDED_NARRATION_HOLD_BOTTOM_MS = 1_500;
export const FOLDED_NARRATION_FADE_MS = 180;
const FOLDED_NARRATION_ANIM_MAX_DT_MS = 64;

export type FoldedNarrationRollPhase =
  | "idle"
  | "streamingFollow"
  | "holdTop"
  | "rollingDown"
  | "holdBottom"
  | "fadingOut"
  | "fadingIn";

export interface FoldedNarrationRollState {
  phase: FoldedNarrationRollPhase;
  offsetPx: number;
  opacity: number;
  phaseElapsedMs: number;
}

export interface FoldedNarrationRollStepInput {
  dtMs: number;
  maxOffsetPx: number;
  streaming: boolean;
  reducedMotion: boolean;
}

export interface FoldedNarrationRollStepResult {
  state: FoldedNarrationRollState;
  /** null 表示空闲不调度；0 表示下一 rAF 帧推进；>0 表示停留阶段用单次定时器唤醒（零空转 rAF）。 */
  wakeAfterMs: number | null;
}

export const IDLE_FOLDED_NARRATION_ROLL_STATE: FoldedNarrationRollState = {
  phase: "idle",
  offsetPx: 0,
  opacity: 1,
  phaseElapsedMs: 0,
};

/**
 * 折叠运行态超 3 行过程旁白的动态纵向滚屏状态机（纯函数）。
 *
 * - 内容未超 3 行（maxOffset <= 1px）：保持 idle，不调度任何 rAF/timer；
 * - 流式输出中：平滑缓动追底，收敛后立即停止 rAF；
 * - 流式结束且超 3 行：顶部停留（单次 timer）-> 匀速纵向滚动（rAF）-> 底部停留（单次 timer）
 *   -> 淡出复位回顶 -> 淡入循环；流式刚结束时先在底部停留，避免正读到末尾时突跳回顶；
 * - reduced-motion：禁用连续动画，流式直达底部、静态停顶。
 */
export function stepFoldedNarrationRoll(
  state: FoldedNarrationRollState,
  input: FoldedNarrationRollStepInput,
): FoldedNarrationRollStepResult {
  const maxOffset =
    Number.isFinite(input.maxOffsetPx) && input.maxOffsetPx > FOLDED_NARRATION_OVERFLOW_EPSILON_PX
      ? input.maxOffsetPx
      : 0;
  if (maxOffset === 0) {
    return { state: IDLE_FOLDED_NARRATION_ROLL_STATE, wakeAfterMs: null };
  }

  const rawDt = Number.isFinite(input.dtMs) && input.dtMs > 0 ? input.dtMs : 0;
  const animDt = Math.min(FOLDED_NARRATION_ANIM_MAX_DT_MS, rawDt);
  const clampedOffset = Math.max(0, Math.min(maxOffset, state.offsetPx));

  if (input.reducedMotion) {
    return input.streaming
      ? {
          state: { phase: "streamingFollow", offsetPx: maxOffset, opacity: 1, phaseElapsedMs: 0 },
          wakeAfterMs: null,
        }
      : {
          state: { phase: "holdTop", offsetPx: 0, opacity: 1, phaseElapsedMs: 0 },
          wakeAfterMs: null,
        };
  }

  if (input.streaming) {
    const remaining = maxOffset - clampedOffset;
    if (Math.abs(remaining) <= FOLDED_NARRATION_STREAM_SETTLE_EPSILON_PX) {
      return {
        state: { phase: "streamingFollow", offsetPx: maxOffset, opacity: 1, phaseElapsedMs: 0 },
        wakeAfterMs: null,
      };
    }
    const factor = animDt > 0 ? 1 - Math.exp(-animDt / FOLDED_NARRATION_STREAM_FOLLOW_TAU_MS) : 0;
    const nextOffset = clampedOffset + remaining * factor;
    if (Math.abs(maxOffset - nextOffset) <= FOLDED_NARRATION_STREAM_SETTLE_EPSILON_PX) {
      return {
        state: { phase: "streamingFollow", offsetPx: maxOffset, opacity: 1, phaseElapsedMs: 0 },
        wakeAfterMs: null,
      };
    }
    return {
      state: { phase: "streamingFollow", offsetPx: nextOffset, opacity: 1, phaseElapsedMs: 0 },
      wakeAfterMs: 0,
    };
  }

  if (state.phase === "idle") {
    return {
      state: { phase: "holdTop", offsetPx: 0, opacity: 1, phaseElapsedMs: 0 },
      wakeAfterMs: FOLDED_NARRATION_HOLD_TOP_MS,
    };
  }

  if (state.phase === "streamingFollow") {
    if (clampedOffset >= maxOffset - FOLDED_NARRATION_OVERFLOW_EPSILON_PX) {
      return {
        state: { phase: "holdBottom", offsetPx: maxOffset, opacity: 1, phaseElapsedMs: 0 },
        wakeAfterMs: FOLDED_NARRATION_HOLD_BOTTOM_MS,
      };
    }
    if (clampedOffset <= FOLDED_NARRATION_OVERFLOW_EPSILON_PX) {
      return {
        state: { phase: "holdTop", offsetPx: 0, opacity: 1, phaseElapsedMs: 0 },
        wakeAfterMs: FOLDED_NARRATION_HOLD_TOP_MS,
      };
    }
    return {
      state: { phase: "rollingDown", offsetPx: clampedOffset, opacity: 1, phaseElapsedMs: 0 },
      wakeAfterMs: 0,
    };
  }

  if (state.phase === "holdTop") {
    const elapsed = state.phaseElapsedMs + rawDt;
    if (elapsed >= FOLDED_NARRATION_HOLD_TOP_MS) {
      return {
        state: { phase: "rollingDown", offsetPx: 0, opacity: 1, phaseElapsedMs: 0 },
        wakeAfterMs: 0,
      };
    }
    return {
      state: { phase: "holdTop", offsetPx: 0, opacity: 1, phaseElapsedMs: elapsed },
      wakeAfterMs: Math.max(16, FOLDED_NARRATION_HOLD_TOP_MS - elapsed),
    };
  }

  if (state.phase === "rollingDown") {
    const nextOffset = Math.min(
      maxOffset,
      clampedOffset + (FOLDED_NARRATION_ROLL_SPEED_PX_PER_SEC * animDt) / 1000,
    );
    if (nextOffset >= maxOffset - 0.25) {
      return {
        state: { phase: "holdBottom", offsetPx: maxOffset, opacity: 1, phaseElapsedMs: 0 },
        wakeAfterMs: FOLDED_NARRATION_HOLD_BOTTOM_MS,
      };
    }
    return {
      state: { phase: "rollingDown", offsetPx: nextOffset, opacity: 1, phaseElapsedMs: 0 },
      wakeAfterMs: 0,
    };
  }

  if (state.phase === "holdBottom") {
    const elapsed = state.phaseElapsedMs + rawDt;
    if (elapsed >= FOLDED_NARRATION_HOLD_BOTTOM_MS) {
      return {
        state: { phase: "fadingOut", offsetPx: maxOffset, opacity: 1, phaseElapsedMs: 0 },
        wakeAfterMs: 0,
      };
    }
    return {
      state: { phase: "holdBottom", offsetPx: maxOffset, opacity: 1, phaseElapsedMs: elapsed },
      wakeAfterMs: Math.max(16, FOLDED_NARRATION_HOLD_BOTTOM_MS - elapsed),
    };
  }

  if (state.phase === "fadingOut") {
    const elapsed = state.phaseElapsedMs + animDt;
    if (elapsed >= FOLDED_NARRATION_FADE_MS) {
      return {
        state: { phase: "fadingIn", offsetPx: 0, opacity: 0, phaseElapsedMs: 0 },
        wakeAfterMs: 0,
      };
    }
    return {
      state: {
        phase: "fadingOut",
        offsetPx: maxOffset,
        opacity: Math.max(0, 1 - elapsed / FOLDED_NARRATION_FADE_MS),
        phaseElapsedMs: elapsed,
      },
      wakeAfterMs: 0,
    };
  }

  // phase === "fadingIn"
  const elapsed = state.phaseElapsedMs + animDt;
  if (elapsed >= FOLDED_NARRATION_FADE_MS) {
    return {
      state: { phase: "holdTop", offsetPx: 0, opacity: 1, phaseElapsedMs: 0 },
      wakeAfterMs: FOLDED_NARRATION_HOLD_TOP_MS,
    };
  }
  return {
    state: {
      phase: "fadingIn",
      offsetPx: 0,
      opacity: Math.min(1, elapsed / FOLDED_NARRATION_FADE_MS),
      phaseElapsedMs: elapsed,
    },
    wakeAfterMs: 0,
  };
}
