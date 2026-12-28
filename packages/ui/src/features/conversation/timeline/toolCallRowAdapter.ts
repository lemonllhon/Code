// v4 ToolCallRow → 旧 ToolCallBlocks 输入形态（TaskChatToolCallTreeNode）适配。
// 纯函数：ToolCallBlock 及其 renderers（execute/read/edit/...）吃的是旧 LCode Agent 的
// TaskChatToolCall 形态；v4 row 自包含，字段一一映射即可，不需要看别的行。
import { toolCallPresentationStatus } from "./toolCallPresentationStatus.js";
import { buildLCodeStreamingToolInputPreview, toolNonExecutionReason } from "@lcode/shared";
import { formatToolOperationLabel } from "./conversationToolLiveSummary.js";
import type { SubagentRow, ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import { agentFailureMessageId } from "../model/agentFailureSummary.js";
import type { TaskChatToolCallTreeNode } from "@/features/tool-calls/model/toolCallTree.js";
import { normalizeWrappedErrorText } from "@/features/tool-calls/model/toolError.js";

// v4 status → 旧 ChatToolCall.status（mapToolStatus 的输入词表：
// pending/in_progress/completed/failed/stopped）。
// pendingApproval 视为 pending：审批中输入已定，展示为待执行。
const STATUS_MAP: Record<ReturnType<typeof toolCallPresentationStatus>, string> = {
  deferred: "deferred",
  inputStreaming: "pending",
  pendingApproval: "pending",
  running: "in_progress",
  success: "completed",
  error: "failed",
  cancelled: "stopped",
};

interface ResolvedToolInputPreview {
  input: unknown;
  inputPreviewComplete?: boolean;
  streamingRawInputLength?: number;
}

function isEmptyPlainRecord(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
  );
}

/** input 缺席时，用 v4 inputText 还原完整或流式半截工具参数预览。 */
function resolveToolInputPreview(row: ToolCallRow): ResolvedToolInputPreview {
  if (row.input !== undefined) {
    return {
      input: row.input,
      inputPreviewComplete: true,
      ...(row.inputText.length > 0 ? { streamingRawInputLength: row.inputText.length } : {}),
    };
  }
  if (!row.inputText) {
    return { input: undefined };
  }
  const preview = buildLCodeStreamingToolInputPreview(row.inputText);
  return {
    input: isEmptyPlainRecord(preview.input) ? undefined : preview.input,
    inputPreviewComplete: preview.complete,
    streamingRawInputLength: row.inputText.length,
  };
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function resolveV4ToolErrorText(row: ToolCallRow): string | undefined {
  if (row.status !== "error") {
    return undefined;
  }

  const directMessage = readNonEmptyString(row.error?.message);
  if (directMessage) {
    return directMessage;
  }

  const outputText = readNonEmptyString(row.output?.text);
  if (outputText) {
    return normalizeWrappedErrorText(outputText);
  }

  return readNonEmptyString(row.error?.code);
}

export function toolCallRowToLegacyNode(row: ToolCallRow): TaskChatToolCallTreeNode {
  return adaptToolCallRow(row);
}

// 编排恢复复用原父工具行，父行的终态、时长和输出只属于旧尝试。子行携带的后台尝试是当前展示依据。
export function isBackgroundOrchestrationAttempt(child: SubagentRow) {
  return Boolean(child.orchestration && child.backgrounded);
}

export function adaptToolCallRow(
  parent: ToolCallRow,
  child?: SubagentRow,
): TaskChatToolCallTreeNode {
  const row: ToolCallRow =
    child && isBackgroundOrchestrationAttempt(child)
      ? {
          ...parent,
          status: child.status === "failed" ? "error" : child.status,
          startedAt: child.startedAt,
          endedAt: child.endedAt,
          output: undefined,
          outputPreview: undefined,
          display: undefined,
          error: undefined,
        }
      : parent;
  // 后台启动成功后，父工具行仍是 success。子行一旦结算，以子终态展示失败或取消。
  const legacyStatus =
    child?.status === "failed"
      ? "failed"
      : child?.status === "cancelled"
        ? "stopped"
        : STATUS_MAP[toolCallPresentationStatus(row)];
  const isAgent = row.toolName === "Agent" || row.toolName === "Task";
  const failedAgent = isAgent && legacyStatus === "failed";
  const terminalAgent = failedAgent || (isAgent && legacyStatus === "stopped");
  const errorText = resolveV4ToolErrorText(row);
  const nonExecutionReason =
    legacyStatus === "deferred" ? toolNonExecutionReason(row.error) : undefined;
  const inputPreview = resolveToolInputPreview(row);
  // CUA 等结构化展示事实位于 output.display；顶层 display 仅是旧 Node REPL 图片通道。
  // 优先读取 canonical output，同时保留旧快照和 Browser 轮尾截图的兼容路径。
  const display = row.output?.display ?? row.display;
  // CUA v1 历史 display 会重复保存 input；工具调用行已经持有唯一输入，桥接时丢弃旧副本。
  const legacyDisplay =
    display?.kind === "cua" ? (({ input: _legacyInput, ...rest }) => rest)(display) : display;
  return {
    toolCall: {
      toolId: row.toolCallId,
      toolName: row.toolName,
      // kind 兼容旧聚合分类：v4 下没有旧 LCode Agent 快照形态，直接用固定工具名。
      kind: row.toolName,
      input: inputPreview.input,
      status: legacyStatus,
      ...(nonExecutionReason ? { nonExecutionReason, title: formatToolOperationLabel(row) } : {}),
      output: terminalAgent ? undefined : row.output?.text,
      ...(failedAgent
        ? {
            agentFailureMessageId: agentFailureMessageId(
              child?.status === "failed" ? child.summaryText : undefined,
              row.error,
              row.error?.message,
              row.status === "error" ? row.output?.text : undefined,
            ),
          }
        : {}),
      // 成功的后台 Agent 仍桥接活动正文；失败或取消只把概括传给卡片。
      ...(isAgent && !terminalAgent && row.output?.text ? { content: row.output.text } : {}),
      // v4 row 是自包含投影，部分 provider 只把工具失败正文塞进 output，
      // 不补回 legacy error 会让 ToolOutput 看不到失败原因，只剩一张空的 failed 摘要。
      error: terminalAgent ? undefined : errorText,
      raw: {
        error: terminalAgent ? undefined : row.error,
        rawOutput: terminalAgent ? undefined : row.output?.text,
        outputPreview: row.outputPreview,
        outputTruncated: row.output?.truncated,
        status: legacyStatus,
        toolCallId: row.toolCallId,
        toolName: row.toolName,
        v4Status: row.status,
        ...(row.cuaApp ? { cuaApp: row.cuaApp } : {}),
        ...(legacyDisplay ? { display: legacyDisplay } : {}),
        inputPreviewComplete: inputPreview.inputPreviewComplete,
        streamingRawInputLength: inputPreview.streamingRawInputLength,
      },
      startedAt: typeof row.startedAt === "number" ? row.startedAt : undefined,
      endedAt: typeof row.endedAt === "number" ? row.endedAt : undefined,
    },
    // subagent 不内嵌 child rows；v4 工具行没有子树，嵌套工具在旧形态里也
    // 由独立 row（subagent/toolCall）表达。
    childToolCalls: [],
  };
}
