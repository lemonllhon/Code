import type {
  ReasoningRow,
  SessionActivitySummary,
  TimelineMarkerRow,
  ToolCallRow,
} from "@lcode/shared/lcode-protocol-v4";
import type { AssistantWorkRow } from "./conversationTurnFlowItems.js";
import { getLspSourceTarget } from "@/features/tool-calls/model/lspPresentation.js";

const LONG_CONTEXT_WAIT_THRESHOLD_MS = 5_000;
const LONG_CONTEXT_TOKEN_THRESHOLD = 80_000;
export const COMPACTING_PROGRESS_THRESHOLD_MS = 5_000;
export const TOOL_RUNNING_ELAPSED_THRESHOLD_MS = 5_000;

const MAX_TARGET_CHARS = 40;
const MAX_BASENAME_CHARS = 48;
const MAX_BASH_TAIL_CHARS = 120;
const ANSI_ESCAPE_PATTERN =
  // 仅剥离 CSI/OSC 控制序列，避免终端颜色代码污染折叠单行预览。
  new RegExp(String.raw`\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))`, "gu");

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readFirstNonEmptyString(
  record: Record<string, unknown> | null,
  keys: readonly string[],
): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function truncateText(text: string, maxChars: number): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function formatBasename(pathText: string): string | undefined {
  const normalized = pathText.replace(/[\\/]+$/u, "");
  if (!normalized) return undefined;
  const segments = normalized.split(/[\\/]/u).filter(Boolean);
  const last = segments.at(-1);
  return last ? truncateText(last, MAX_BASENAME_CHARS) : undefined;
}

function formatSafeUrlTarget(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl);
    const pathname = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
    return truncateText(`${parsed.hostname}${pathname}`, MAX_TARGET_CHARS);
  } catch {
    return undefined;
  }
}

function formatSafeGitSubcommand(raw: string): string | undefined {
  const tokens = raw
    .trim()
    .split(/\s+/u)
    .filter((token) => token.length > 0 && !token.startsWith("-"));
  if (tokens.length === 0) return undefined;
  const first = tokens[0] === "git" ? tokens[1] : tokens[0];
  return first ? truncateText(first, 24) : undefined;
}

export function formatToolOperationTarget(row: ToolCallRow): string | undefined {
  const input = asRecord(row.input);
  if (!input) return undefined;
  const normalized = row.toolName.toLowerCase();
  if (normalized === "lsp") return getLspSourceTarget(input);
  if (
    normalized === "read" ||
    normalized === "readfile" ||
    normalized === "outline" ||
    normalized === "edit" ||
    normalized === "fileedit" ||
    normalized === "multiedit" ||
    normalized === "write" ||
    normalized === "filewrite" ||
    normalized === "delete"
  ) {
    if (normalized === "outline" && typeof input.query === "string" && input.query.trim())
      return truncateText(input.query.trim(), MAX_TARGET_CHARS);
    const pathText = readFirstNonEmptyString(input, [
      "file_path",
      "filePath",
      "path",
      "target_file",
      "filename",
    ]);
    return pathText ? formatBasename(pathText) : undefined;
  }
  if (normalized === "grep" || normalized === "search" || normalized === "ripgrep") {
    const pattern = readFirstNonEmptyString(input, ["pattern", "query", "regex"]);
    return pattern ? truncateText(pattern, MAX_TARGET_CHARS) : undefined;
  }
  if (normalized === "glob" || normalized === "findfiles") {
    const pattern = readFirstNonEmptyString(input, ["pattern", "glob", "path"]);
    return pattern ? truncateText(pattern, MAX_TARGET_CHARS) : undefined;
  }
  if (normalized === "git") {
    const subcommand = readFirstNonEmptyString(input, [
      "subcommand",
      "action",
      "operation",
      "command",
    ]);
    return subcommand ? formatSafeGitSubcommand(subcommand) : undefined;
  }
  if (normalized === "readsessioncontext") {
    const target = readFirstNonEmptyString(input, ["query", "topic", "section", "target"]);
    return target ? truncateText(target, 36) : undefined;
  }
  if (normalized === "sessionhistorysearch") {
    const query = readFirstNonEmptyString(input, ["query", "pattern", "keyword"]);
    return query ? truncateText(query, 36) : undefined;
  }
  if (normalized === "websearch") {
    const query = readFirstNonEmptyString(input, ["query", "q"]);
    return query ? truncateText(query, MAX_TARGET_CHARS) : undefined;
  }
  if (normalized === "webfetch") {
    const url = readFirstNonEmptyString(input, ["url"]);
    return url ? formatSafeUrlTarget(url) : undefined;
  }
  if (normalized === "bashbatch") {
    if (Array.isArray(input.cmds) && input.cmds.length > 0) return `${input.cmds.length} commands`;
    if (Array.isArray(input.jobs) && input.jobs.length > 0) return `${input.jobs.length} jobs`;
  }
  return undefined;
}

export function formatToolOperationLabel(row: ToolCallRow): string {
  const input = asRecord(row.input);
  // 只使用已提交的操作说明；命令正文、原始输出和推理不作为状态标题。
  if (
    (row.toolName === "Bash" || row.toolName === "BashBatch") &&
    input &&
    typeof input.description === "string"
  ) {
    return input.description.slice(0, 160).trim() || row.toolName;
  }
  const target = formatToolOperationTarget(row);
  return target ? `${row.toolName} ${target}` : row.toolName;
}

export function resolveSemanticToolKindMessageId(toolName: string): string | undefined {
  switch (toolName.toLowerCase()) {
    case "readsessioncontext":
      return "chat.toolCall.kind.sessionContext";
    case "sessionhistorysearch":
      return "chat.toolCall.kind.sessionHistorySearch";
    case "git":
      return "chat.toolCall.kind.git";
    case "websearch":
      return "chat.toolCall.kind.webSearch";
    case "webfetch":
      return "chat.toolCall.kind.webFetch";
    default:
      return undefined;
  }
}

export function extractRunningBashTailLine(row: ToolCallRow): string | undefined {
  if ((row.toolName !== "Bash" && row.toolName !== "BashBatch") || row.status !== "running") {
    return undefined;
  }
  // 根因：v4 协议中运行中 Bash 的实时输出通过 ToolCallProgress 写入 row.outputPreview，
  // row.output 仅在 ToolCallResult 终态写入；原实现只读 row.output 导致折叠态实时尾行始终空白。
  // 修复依据：优先读取运行态 outputPreview（text / fullText），保留 row.output 作为兼容兜底，
  // 并兼容 \r 单行进度刷新，确保折叠态能实时展示最新一行输出。
  const previewRaw = row.outputPreview?.text || row.outputPreview?.fullText;
  const outputRaw =
    row.output?.display?.kind === "bash_output" ? row.output.display.output : row.output?.text;
  const raw = previewRaw || outputRaw;
  if (!raw) return undefined;
  const cleaned = raw.replace(ANSI_ESCAPE_PATTERN, "");
  const lines = cleaned.split(/\r\n|\n|\r/u);
  for (let index = lines.length - 1; index >= 0; index--) {
    const trimmed = lines[index]?.trim();
    if (trimmed) {
      return truncateText(trimmed, MAX_BASH_TAIL_CHARS);
    }
  }
  return undefined;
}

export function formatCompactTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/u, "")}M`;
  }
  if (tokens >= 10_000) {
    return `${Math.round(tokens / 1_000)}k`;
  }
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(1).replace(/\.0$/u, "")}k`;
  }
  return String(Math.floor(tokens));
}

export interface CompactingProgressState {
  showProgress: boolean;
  elapsedMs: number;
  formattedTokens?: string;
  waitMsUntilProgress?: number;
}

export function resolveCompactingProgress(options: {
  startedAt: number;
  inputTokens?: number;
  nowMs: number;
}): CompactingProgressState {
  const elapsedMs = Math.max(0, options.nowMs - options.startedAt);
  if (elapsedMs < COMPACTING_PROGRESS_THRESHOLD_MS) {
    return {
      showProgress: false,
      elapsedMs,
      waitMsUntilProgress: COMPACTING_PROGRESS_THRESHOLD_MS - elapsedMs,
    };
  }
  const formattedTokens =
    options.inputTokens !== undefined &&
    Number.isFinite(options.inputTokens) &&
    options.inputTokens > 0
      ? formatCompactTokenCount(options.inputTokens)
      : undefined;
  return {
    showProgress: true,
    elapsedMs,
    ...(formattedTokens ? { formattedTokens } : {}),
  };
}

export interface RunningToolElapsedProgressState {
  showElapsed: boolean;
  elapsedMs: number;
  waitMsUntilElapsed?: number;
}

export function resolveRunningToolElapsedProgress(options: {
  active: boolean;
  startedAt?: number;
  fallbackStartedAt?: number;
  nowMs: number;
  thresholdMs?: number;
}): RunningToolElapsedProgressState {
  if (!options.active) {
    return { showElapsed: false, elapsedMs: 0 };
  }
  const anchorStartedAt =
    typeof options.startedAt === "number" && Number.isFinite(options.startedAt)
      ? options.startedAt
      : typeof options.fallbackStartedAt === "number" && Number.isFinite(options.fallbackStartedAt)
        ? options.fallbackStartedAt
        : undefined;
  if (anchorStartedAt === undefined) {
    return { showElapsed: false, elapsedMs: 0 };
  }
  const thresholdMs = options.thresholdMs ?? TOOL_RUNNING_ELAPSED_THRESHOLD_MS;
  const elapsedMs = Math.max(0, options.nowMs - anchorStartedAt);
  if (elapsedMs < thresholdMs) {
    return {
      showElapsed: false,
      elapsedMs,
      waitMsUntilElapsed: thresholdMs - elapsedMs,
    };
  }
  return { showElapsed: true, elapsedMs };
}

export interface SessionActivityDisplay {
  messageId:
    | "chat.activity.preparing"
    | "chat.activity.preparingWithElapsed"
    | "chat.activity.waitingForModel"
    | "chat.activity.waitingForModelWithElapsed"
    | "chat.activity.waitingForModelLongContext"
    | "chat.activity.waitingForModelLongContextWithElapsed"
    | "chat.activity.compacting"
    | "chat.activity.compactingWithElapsed"
    | "chat.activity.compactingWithTokensAndElapsed";
  values?: { tokens: string };
  elapsedMs?: number;
  waitMsUntilLongContext?: number;
  tickIntervalMs?: number;
}

export function resolveSessionActivityDisplay(
  activity: SessionActivitySummary,
  nowMs: number,
): SessionActivityDisplay {
  if (activity.phase === "preparing") {
    const elapsedMs = Math.max(0, nowMs - activity.startedAt);
    if (elapsedMs >= LONG_CONTEXT_WAIT_THRESHOLD_MS) {
      return {
        messageId: "chat.activity.preparingWithElapsed",
        elapsedMs,
        tickIntervalMs: 1_000,
      };
    }
    return {
      messageId: "chat.activity.preparing",
      waitMsUntilLongContext: LONG_CONTEXT_WAIT_THRESHOLD_MS - elapsedMs,
    };
  }
  if (activity.phase === "compacting") {
    const progress = resolveCompactingProgress({
      startedAt: activity.startedAt,
      inputTokens: activity.inputTokens,
      nowMs,
    });
    if (!progress.showProgress) {
      return {
        messageId: "chat.activity.compacting",
        waitMsUntilLongContext: progress.waitMsUntilProgress,
      };
    }
    return progress.formattedTokens
      ? {
          messageId: "chat.activity.compactingWithTokensAndElapsed",
          values: { tokens: progress.formattedTokens },
          elapsedMs: progress.elapsedMs,
          tickIntervalMs: 1_000,
        }
      : {
          messageId: "chat.activity.compactingWithElapsed",
          elapsedMs: progress.elapsedMs,
          tickIntervalMs: 1_000,
        };
  }
  // 根因：短/长上下文 waitingForModel 此前无按秒递增耗时，上游 TTFT 达 5s~78s 时界面长期静止。
  // 修复依据：与 compacting 对齐，不足 5s 保持简洁原文，满 5s 后按 1Hz 展示已等待时长。
  const inputTokens = activity.inputTokens ?? 0;
  const elapsedMs = Math.max(0, nowMs - activity.startedAt);
  if (elapsedMs < LONG_CONTEXT_WAIT_THRESHOLD_MS) {
    return {
      messageId: "chat.activity.waitingForModel",
      waitMsUntilLongContext: LONG_CONTEXT_WAIT_THRESHOLD_MS - elapsedMs,
    };
  }
  if (inputTokens >= LONG_CONTEXT_TOKEN_THRESHOLD) {
    return {
      messageId: "chat.activity.waitingForModelLongContextWithElapsed",
      values: { tokens: formatCompactTokenCount(inputTokens) },
      elapsedMs,
      tickIntervalMs: 1_000,
    };
  }
  return {
    messageId: "chat.activity.waitingForModelWithElapsed",
    elapsedMs,
    tickIntervalMs: 1_000,
  };
}

export function isRunningMaintenanceTimelineMarker(
  row: AssistantWorkRow,
): row is TimelineMarkerRow {
  return (
    row.kind === "timelineMarker" &&
    ((row.marker.type === "compact" && row.marker.status === "running") ||
      (row.marker.type === "goalVerify" && row.marker.outcome === "running"))
  );
}

export function isLiveProcessRowActive(
  row: ReasoningRow | ToolCallRow | TimelineMarkerRow,
): boolean {
  if (row.kind === "timelineMarker") return isRunningMaintenanceTimelineMarker(row);
  // 根因：空文本的 streaming reasoning 行会被渲染层隐藏，不应抢占 waitingForModel 提示。
  if (row.kind === "reasoning") return row.state === "streaming" && row.text.trim().length > 0;
  return (
    row.status === "running" || row.status === "inputStreaming" || row.status === "pendingApproval"
  );
}

/**
 * 计算折叠态实时工具摘要的 secondaryText。
 * 根因：search/todo 的 ExploreChildSummary 已将目标（如 Grep pattern）放入 primaryText 并刻意留空
 * secondaryText；若继续用 `summary?.secondaryText ?? semanticTarget` 回退，会在同一行渲染两遍 pattern。
 * 修复依据：命中共享 summary 时严格沿用 summary.secondaryText，仅无 summary 时回退 path / semanticTarget。
 */
export function resolveLiveToolSummarySecondaryText<TSecondary>(
  summary: { secondaryText?: TSecondary } | null | undefined,
  fallbackPath: string | undefined,
  semanticTarget: string | undefined,
): TSecondary | string | undefined {
  return summary ? summary.secondaryText : (fallbackPath ?? semanticTarget);
}
