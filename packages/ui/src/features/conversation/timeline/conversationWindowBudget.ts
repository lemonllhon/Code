import {
  PROTOCOL_V4_LIMITS,
  type ConversationRow,
  type ConversationSnapshot,
  type ConversationTopicFrame,
  type ToolCallRow,
} from "@lcode/shared/lcode-protocol-v4";

/** 初始快照首轮残缺时，单轮自动补齐最多拉取的 rows/range 页数（每页 200 行，上限 400 行）。 */
export const LEADING_TURN_COMPLETE_MAX_PAGES = 2;

/** 活跃视图贴底（无历史保留租约）时触发头部裁剪的高水位与目标行数。 */
export const ACTIVE_WINDOW_TRIM_HIGH_WATER_ROWS = 360;
export const ACTIVE_WINDOW_TRIM_TARGET_ROWS = 180;
/**
 * 活跃可见视图内至少保留的完整轮次数与安全硬上限。
 * 根因：折叠多步执行卡后单轮 200+ 行仅占约 216px 视觉高度，旧纯行数裁剪会把全部前置轮次裁光导致半屏空白。
 * 硬上限高于视口补齐预算（760 行），彻底避免「视口补齐 ↔ 实时增量裁剪」震荡。
 */
export const ACTIVE_WINDOW_TRIM_MIN_TURNS = 4;
export const ACTIVE_WINDOW_TRIM_HARD_CAP_ROWS = 960;

/** 折叠态首屏不足一屏时，按真实 DOM 高度触发的视口历史补齐上限（单 session/epoch）。 */
export const VIEWPORT_BACKFILL_MAX_PAGES = 3;
export const VIEWPORT_BACKFILL_MAX_WINDOW_ROWS = 760;

/** 会话切走进入 keepWarm（无活跃视图且无待确认命令）时的头部收缩阈值与目标行数。 */
export const KEEP_WARM_WINDOW_MAX_ROWS = 180;
export const KEEP_WARM_WINDOW_TARGET_ROWS = 120;

export interface TrimWindowHeadOptions {
  /** 活跃可见视图内至少保留的完整轮次数（含当前尾轮）。 */
  minKeepTurns?: number;
  /** minKeepTurns 的安全硬上限；超出后优先按硬上限回收，仍绝不截断最后 1 轮。 */
  hardCapRows?: number;
}

const TERMINAL_PLAN_STATUSES: ReadonlySet<ToolCallRow["status"]> = new Set([
  "success",
  "error",
  "cancelled",
]);

/**
 * 还有更早历史可拉 ⇔ 窗口首行不是全序首行（firstRowId 判定）。
 * 纯函数供 store/组件共用；快照缺失/空窗口/未知 firstRowId 一律 false。
 */
export function hasOlderRows(snapshot: ConversationSnapshot | null): boolean {
  if (!snapshot) return false;
  const first = snapshot.rows.window[0];
  if (!first || snapshot.rows.firstRowId === null) return false;
  return first.rowId > snapshot.rows.firstRowId;
}

/**
 * 冷快照尾窗是否从一个 turn 的中间截断。turnHeader 是完整 turn 的权威起点；首行允许是
 * lightBoundary，因此不能只判断首行 kind，必须检查首个 turn 在当前窗口里是否已有 header。
 */
export function shouldAutoLoadIncompleteLeadingTurn(
  snapshot: ConversationSnapshot | null,
  loadingOlder: boolean,
): boolean {
  if (loadingOlder || !hasOlderRows(snapshot) || !snapshot) return false;
  const leadingTurnId = snapshot.rows.window[0]?.turnId;
  if (!leadingTurnId) return false;
  return !snapshot.rows.window.some(
    (row) => row.turnId === leadingTurnId && row.kind === "turnHeader",
  );
}

/**
 * rows/range 结果并入本地窗口（合并规范）：按 rowId 键控、只收
 * 窗口首行之前的行、去重后前插；顺序键 = rowId 升序（全序保证）。
 * 返回 null 表示无可并入行（窗口无变化，调用方不换引用）。
 */
export function mergeOlderRows(
  window: readonly ConversationRow[],
  fetched: readonly ConversationRow[],
): ConversationRow[] | null {
  const firstRowId = window[0]?.rowId ?? Number.POSITIVE_INFINITY;
  const older = fetched.filter((row) => row.rowId < firstRowId);
  if (older.length === 0) return null;
  return [...older, ...window];
}

/** 合并 rows/range 响应并在 `hasMore === false` 时收敛 `firstRowId`，避免空洞首行重复翻页。 */
export function applyOlderRowsPage(
  snapshot: ConversationSnapshot,
  fetched: readonly ConversationRow[],
  hasMore: boolean,
): ConversationSnapshot | null {
  const merged = mergeOlderRows(snapshot.rows.window, fetched);
  const nextWindow = merged ?? snapshot.rows.window;
  const nextFirstRowId = !hasMore
    ? (nextWindow[0]?.rowId ?? snapshot.rows.firstRowId)
    : snapshot.rows.firstRowId;
  if (merged === null && nextFirstRowId === snapshot.rows.firstRowId) return null;
  return {
    ...snapshot,
    rows: { ...snapshot.rows, window: nextWindow, firstRowId: nextFirstRowId },
  };
}

function isTurnLightBoundary(row: ConversationRow | undefined, turnId: string): boolean {
  return (
    row !== undefined &&
    row.turnId === turnId &&
    row.kind === "timelineMarker" &&
    row.lane === "lightBoundary"
  );
}

/**
 * 查找指定 turnId 在行序列中的权威起点索引（turnHeader 及紧邻同轮的前置 lightBoundary 标记）。
 * 未找到该轮 turnHeader 时返回 -1。
 */
function findTurnStartIndex(rows: readonly ConversationRow[], turnId: string): number {
  const headerIndex = rows.findIndex((row) => row.turnId === turnId && row.kind === "turnHeader");
  if (headerIndex < 0) return -1;
  let start = headerIndex;
  while (start > 0 && isTurnLightBoundary(rows[start - 1], turnId)) {
    start -= 1;
  }
  return start;
}

/**
 * 将单轮自动补齐拉回的更早行并入当前窗口，并裁掉溢出到更早轮次的残缺前缀。
 *
 * 修复依据：过去用固定 60 行补齐首轮时，本页补回目标 turnHeader 后多出来的行常落进
 * 上一轮中部，导致 window[0] 再次缺 turnHeader 并触发多米诺级联（实测打开瞬间连续拉
 * 69 页 / 4,200 行）。这里只保留 targetTurnId 起点之后的连续尾缀，保持 firstRowId 不变，
 * 用户后续主动上滚时再经 rows/range(beforeRowId = window[0].rowId) 无缝续拉上一轮。
 */
export function mergeLeadingTurnCompletionRows(
  window: readonly ConversationRow[],
  fetched: readonly ConversationRow[],
  targetTurnId: string,
): { window: ConversationRow[]; completed: boolean } | null {
  const firstRowId = window[0]?.rowId ?? Number.POSITIVE_INFINITY;
  const older = fetched.filter((row) => row.rowId < firstRowId);
  if (older.length === 0) return null;

  const targetStartInOlder = findTurnStartIndex(older, targetTurnId);
  if (targetStartInOlder >= 0) {
    return {
      window: [...older.slice(targetStartInOlder), ...window],
      completed: true,
    };
  }

  // 若本页开头已经进入更早的 turnId 却没有遇到 targetTurnId 的 turnHeader，说明该轮本身
  // 不含 header（如遗留/合成边界），此时只保留属于 targetTurnId 的前缀并结束补齐，绝不跨轮。
  if (older[0]?.turnId !== targetTurnId) {
    const firstTargetIndex = older.findIndex((row) => row.turnId === targetTurnId);
    if (firstTargetIndex < 0) {
      return { window: [...window], completed: true };
    }
    return {
      window: [...older.slice(firstTargetIndex), ...window],
      completed: true,
    };
  }

  return {
    window: [...older, ...window],
    completed: false,
  };
}

/**
 * 按完整 Turn 边界从头部裁剪窗口，释放离底阅读或长跑会话累积的旧行。
 *
 * 约束：
 * - 仅在长度超过 highWaterRows 时触发；
 * - 保留连续尾缀，且不裁断最后一个（或运行中）轮次，长度不低于协议尾窗 60 行；
 * - 新窗口起点对齐到某轮 turnHeader（含紧邻同轮 lightBoundary），避免裁剪后制造残缺首轮；
 * - 调用方保持 firstRowId / totalCount / seq / logEpoch 不变，上滑可透明再拉。
 */
export function trimWindowHeadToBudget(
  window: readonly ConversationRow[],
  targetRows: number,
  highWaterRows: number = targetRows,
  options?: TrimWindowHeadOptions,
): ConversationRow[] | null {
  if (window.length <= highWaterRows) return null;
  const minKeepRows = PROTOCOL_V4_LIMITS.snapshotTailWindowRows;
  const effectiveTarget = Math.max(minKeepRows, targetRows);
  const lastTurnId = window[window.length - 1]?.turnId;
  if (!lastTurnId) return null;

  let lastTurnStart = findTurnStartIndex(window, lastTurnId);
  if (lastTurnStart < 0) {
    lastTurnStart = window.findIndex((row) => row.turnId === lastTurnId);
  }
  if (lastTurnStart <= 0) return null;

  const desiredStart = Math.max(0, window.length - effectiveTarget);
  const maxAllowedCut = Math.min(lastTurnStart, window.length - minKeepRows);
  if (maxAllowedCut <= 0) return null;

  // 收集所有完整轮起点（含 0 与 lastTurnStart），供轮次下限与行预算联合裁决。
  const allCompleteTurnStarts: number[] = [];
  for (let index = 0; index < window.length; index += 1) {
    const row = window[index];
    if (!row || row.kind !== "turnHeader") continue;
    let start = index;
    while (start > 0 && isTurnLightBoundary(window[start - 1], row.turnId)) {
      start -= 1;
    }
    if (allCompleteTurnStarts[allCompleteTurnStarts.length - 1] !== start) {
      allCompleteTurnStarts.push(start);
    }
  }

  const minKeepTurns = Math.max(1, Math.floor(options?.minKeepTurns ?? 1));
  const hardCapRows =
    options?.hardCapRows !== undefined && Number.isFinite(options.hardCapRows)
      ? Math.max(effectiveTarget, Math.floor(options.hardCapRows))
      : null;

  if (minKeepTurns > 1 && allCompleteTurnStarts.length > 0) {
    const protectedStartIndex = Math.max(0, allCompleteTurnStarts.length - minKeepTurns);
    let floorCut = allCompleteTurnStarts[protectedStartIndex] ?? 0;
    if (hardCapRows !== null && window.length - floorCut > hardCapRows) {
      let candidateIndex = protectedStartIndex + 1;
      while (
        candidateIndex < allCompleteTurnStarts.length &&
        allCompleteTurnStarts[candidateIndex]! <= maxAllowedCut &&
        window.length - allCompleteTurnStarts[candidateIndex]! > hardCapRows
      ) {
        candidateIndex += 1;
      }
      floorCut =
        candidateIndex < allCompleteTurnStarts.length
          ? Math.min(allCompleteTurnStarts[candidateIndex]!, maxAllowedCut)
          : maxAllowedCut;
    }
    if (floorCut <= 0) return null;

    const effectiveDesiredStart = Math.min(desiredStart, floorCut);
    const eligibleStarts = allCompleteTurnStarts.filter(
      (start) => start > 0 && start <= maxAllowedCut,
    );
    if (eligibleStarts.length === 0) return null;

    let cutIndex = 0;
    for (const start of eligibleStarts) {
      if (start <= effectiveDesiredStart) cutIndex = start;
      else break;
    }
    if (cutIndex === 0) {
      if (hardCapRows !== null && window.length > hardCapRows) {
        cutIndex = Math.min(floorCut, maxAllowedCut);
      } else {
        return null;
      }
    }
    return cutIndex > 0 ? window.slice(cutIndex) : null;
  }

  // 收集所有位于 (0, maxAllowedCut] 区间内的完整轮起点。
  const turnStarts = allCompleteTurnStarts.filter((start) => start > 0 && start <= maxAllowedCut);
  if (turnStarts.length === 0) return null;

  // 优先选 <= desiredStart 的最晚起点（保留至少 effectiveTarget 行且起点完整）；
  // 若该轮一路延伸到头部，则退而选 > desiredStart 的最早起点（仍保证 >= minKeepRows）。
  let cutIndex = 0;
  for (const start of turnStarts) {
    if (start <= desiredStart) cutIndex = start;
    else break;
  }
  if (cutIndex === 0) {
    cutIndex = turnStarts[0] ?? 0;
  }
  return cutIndex > 0 ? window.slice(cutIndex) : null;
}

/** 活跃可见会话头部裁剪：保留末尾多轮防折叠半屏空白，同时受硬上限约束。 */
export function trimActiveWindowHead(window: readonly ConversationRow[]): ConversationRow[] | null {
  return trimWindowHeadToBudget(
    window,
    ACTIVE_WINDOW_TRIM_TARGET_ROWS,
    ACTIVE_WINDOW_TRIM_HIGH_WATER_ROWS,
    {
      minKeepTurns: ACTIVE_WINDOW_TRIM_MIN_TURNS,
      hardCapRows: ACTIVE_WINDOW_TRIM_HARD_CAP_ROWS,
    },
  );
}

/** 切走进入 keepWarm 的后台会话头部裁剪：维持紧凑行数预算，不增加后台内存。 */
export function trimKeepWarmWindowHead(
  window: readonly ConversationRow[],
): ConversationRow[] | null {
  return trimWindowHeadToBudget(window, KEEP_WARM_WINDOW_TARGET_ROWS, KEEP_WARM_WINDOW_MAX_ROWS);
}

export function shouldInvalidatePlanDirectory(frame: ConversationTopicFrame): boolean {
  if (frame.payload.kind === "snapshot") return true;
  return frame.payload.deltas.some((delta) => {
    if (delta.op === "row.removed") return true;
    if (delta.op !== "row.appended" && delta.op !== "row.upserted") return false;
    const row = delta.row;
    return (
      row.kind === "toolCall" &&
      row.toolName === "ExitPlanMode" &&
      TERMINAL_PLAN_STATUSES.has(row.status)
    );
  });
}

/**
 * 问题导航目录是否需要失效：snapshot 替换、row.removed 分支裁剪、或 realUser userInput 变化。
 */
export function shouldInvalidateTurnNavigatorDirectory(frame: ConversationTopicFrame): boolean {
  if (frame.payload.kind === "snapshot") return true;
  return frame.payload.deltas.some((delta) => {
    if (delta.op === "row.removed") return true;
    if (delta.op !== "row.appended" && delta.op !== "row.upserted") return false;
    const row = delta.row;
    return row.kind === "userInput" && row.origin === "realUser";
  });
}

/**
 * 提交纪要文件范围是否需要重新扫描：只响应快照替换、分支裁剪、或 turnHeader 的 fileChanges 变更。
 *
 * 修复依据：过去把整个 rows.window 内的 turnHeader 列表塞进 refreshKey，导致每次上滑
 * loadOlder 或头部裁剪都会取消并重发完整 63 页会话文件扫描。改为仅在权威事件变更时递增。
 */
export function shouldInvalidateFileChangesScope(frame: ConversationTopicFrame): boolean {
  if (frame.payload.kind === "snapshot") return true;
  return frame.payload.deltas.some((delta) => {
    if (delta.op === "row.removed") return true;
    if (delta.op !== "row.appended" && delta.op !== "row.upserted") return false;
    const row = delta.row;
    return row.kind === "turnHeader" && row.fileChanges !== undefined;
  });
}

export function trimSnapshotWindowOnAppend(
  snapshot: ConversationSnapshot,
  deltas: readonly Extract<
    ConversationTopicFrame["payload"],
    { kind: "deltas" }
  >["deltas"][number][],
  options: { hasViewDemand: boolean; hasOptimisticCommands: boolean },
): ConversationSnapshot | null {
  if (!deltas.some((delta) => delta.op === "row.appended")) return null;
  if (!options.hasViewDemand && options.hasOptimisticCommands) return null;
  const trimmed = options.hasViewDemand
    ? trimActiveWindowHead(snapshot.rows.window)
    : trimWindowHeadToBudget(
        snapshot.rows.window,
        KEEP_WARM_WINDOW_TARGET_ROWS,
        KEEP_WARM_WINDOW_MAX_ROWS,
      );
  return trimmed ? { ...snapshot, rows: { ...snapshot.rows, window: trimmed } } : null;
}
