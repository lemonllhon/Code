import {
  extractPlanStepsFromToolInput,
  isMainAgentToolProjectionSource,
  toolNonExecutionReason,
} from "@lcode/shared";
import type { ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import { formatToolOperationLabel } from "./conversationToolLiveSummary.js";
import type { AssistantWorkRow } from "./conversationTurnFlowItems.js";
import { toolCallPresentationStatus } from "./toolCallPresentationStatus.js";

export function conversationWorkOperation(row: ToolCallRow): string {
  return formatToolOperationLabel(row);
}

type ReportedExit = { name: string; code: string; source: string };
const reportedExits = new WeakMap<ToolCallRow, ReportedExit | null>();

function readReportedExit(row: ToolCallRow): ReportedExit | undefined {
  if (
    row.toolName !== "Bash" ||
    !row.output ||
    (row.status !== "success" && row.status !== "error")
  )
    return;
  if (reportedExits.has(row)) return reportedExits.get(row) ?? undefined;
  // 组合命令的外层成功不代表各项均通过。只接受同一行的具名退出码，避免把上一行普通输出误作检查名。
  const output =
    row.output.display?.kind === "bash_output" ? row.output.display.output : row.output.text;
  let result: ReportedExit | undefined;
  for (const match of output.matchAll(
    /^([\w./:@-][\w ./@:()-]{0,79}?)[ \t]+exit(?: code)?[ \t]*:[ \t]*(-?\d{1,10})[ \t]*\r?$/gim,
  )) {
    const name = match[1]!.trim();
    const code = match[2]!;
    const value = Number(code);
    // Robocopy 用 0 到 7 报告复制结果，只有失败码才应进入折叠诊断。
    if (value === 0 || (/^robocopy(?:\.exe)?$/i.test(name) && value > 0 && value < 8)) continue;
    result = { name, code, source: conversationWorkOperation(row) };
  }
  reportedExits.set(row, result ?? null);
  return result;
}

function toolInputRejected(row: ToolCallRow): boolean {
  // 老会话只持久化了参数错误消息，运行时和冷恢复各自使用通用错误码。
  return (
    (row.error?.code === "fault.runtime.toolFailed" ||
      row.error?.code === "tool_execution_failed") &&
    row.error.message.startsWith("InputValidationError:")
  );
}

export function conversationWorkOverview(rows: readonly AssistantWorkRow[]) {
  let count = 0;
  let requiresAttention = false;
  let reportedExit: ReportedExit | undefined;
  let latest: ToolCallRow | undefined;
  let active: ToolCallRow | undefined;
  let executionFailed: ToolCallRow | undefined;
  let inputRejectedFailed: ToolCallRow | undefined;
  for (const row of rows) {
    if (row.kind !== "toolCall") continue;
    count++;
    if (
      row.status === "pendingApproval" ||
      (row.status === "running" &&
        (row.toolName === "AskUserQuestion" || row.toolName === "ExitPlanMode"))
    )
      requiresAttention = true;
    if (row.toolName === "TodoWrite" && row.status !== "pendingApproval" && row.status !== "error")
      continue;
    reportedExit = readReportedExit(row) ?? reportedExit;
    if (toolCallPresentationStatus(row) === "error") {
      // 真实执行失败优先级高于零副作用的参数校验拒绝，避免后者覆盖前者导致故障告警丢失。
      if (toolInputRejected(row)) inputRejectedFailed = row;
      else executionFailed = row;
    }
    if (row.status === "pendingApproval") active = row;
    else if (
      !row.backgrounded &&
      (row.status === "running" || row.status === "inputStreaming") &&
      active?.status !== "pendingApproval"
    )
      active = row;
    latest = row;
  }
  const current = active ?? latest;
  const hasFailed = Boolean(executionFailed || inputRejectedFailed);
  // 单个待审批或待回答的步骤也要展开，时刻筛选不能遮住真实交互。
  if (!current) return undefined;
  const status = toolCallPresentationStatus(current);
  if (count < 2 && status !== "deferred" && !hasFailed && !reportedExit && !requiresAttention)
    return undefined;
  const earlierExecutionFailure =
    executionFailed && executionFailed !== current ? executionFailed : undefined;
  const earlierInputRejection =
    inputRejectedFailed && inputRejectedFailed !== current ? inputRejectedFailed : undefined;
  const earlierFailure = earlierExecutionFailure ?? earlierInputRejection;
  return {
    action: conversationWorkOperation(current),
    status: status === "error" && toolInputRejected(current) ? ("inputRejected" as const) : status,
    nonExecutionReason: status === "deferred" ? toolNonExecutionReason(current.error) : undefined,
    requiresAttention,
    reportedExit,
    failure: earlierFailure ? conversationWorkOperation(earlierFailure) : undefined,
    failureInputRejected: earlierExecutionFailure ? false : Boolean(earlierInputRejection),
  };
}

/** 折叠工作头是否应展示失败黄色叹号：仅当前/最终失败或此前发生真实执行失败时展示，已自愈的参数校验拒绝降噪不常驻叹号。 */
export function shouldShowCollapsedWorkFailureWarning(
  overview: ReturnType<typeof conversationWorkOverview>,
): boolean {
  if (!overview) return false;
  const currentFailed = overview.status === "error" || overview.status === "inputRejected";
  return currentFailed || Boolean(overview.failure && !overview.failureInputRejected);
}

interface WorkPhase {
  title?: string;
  rows: AssistantWorkRow[];
}

/** undefined 表示没有新的计划快照，null 表示快照里没有唯一进行中的任务。 */
export function updatedConversationWorkTask(row: AssistantWorkRow) {
  if (
    row.kind !== "toolCall" ||
    row.toolName !== "TodoWrite" ||
    row.status !== "success" ||
    !isMainAgentToolProjectionSource(row.input, row.display)
  )
    return undefined;
  const active = extractPlanStepsFromToolInput({ title: row.toolName, input: row.input })?.filter(
    (step) => step.status === "in_progress",
  );
  return active?.length === 1 ? active[0] : null;
}

export function conversationWorkPhases(rows: readonly AssistantWorkRow[]): WorkPhase[] {
  const phases: WorkPhase[] = [];
  let phase: WorkPhase = { rows: [] };
  let activeId: string | undefined;
  for (const row of rows) {
    const next = updatedConversationWorkTask(row);
    if (next !== undefined) {
      if (activeId !== next?.id) {
        if (phase.rows.length) phases.push(phase);
        phase = { title: next?.title, rows: [] };
        activeId = next?.id;
      }
    }
    phase.rows.push(row);
  }
  if (phase.rows.length) phases.push(phase);
  return phases;
}
