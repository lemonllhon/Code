import { extractPlanStepsFromToolInput, isMainAgentToolProjectionSource } from "@lcode/shared";
import type { ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import type { AssistantWorkRow } from "./conversationTurnFlowItems.js";
import { toolCallPresentationStatus } from "./toolCallPresentationStatus.js";

export function conversationWorkOperation(row: ToolCallRow): string {
  const input = row.input;
  // 只使用已提交的操作说明；命令正文、原始输出和推理不作为状态标题。
  if (
    row.toolName === "Bash" &&
    input &&
    typeof input === "object" &&
    "description" in input &&
    typeof input.description === "string"
  ) {
    return input.description.slice(0, 160).trim() || row.toolName;
  }
  return row.toolName;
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
    if (Number(match[2]) !== 0)
      result = { name: match[1]!.trim(), code: match[2]!, source: conversationWorkOperation(row) };
  }
  reportedExits.set(row, result ?? null);
  return result;
}

export function conversationWorkOverview(rows: readonly AssistantWorkRow[]) {
  let count = 0;
  let requiresAttention = false;
  let reportedExit: ReportedExit | undefined;
  let latest: ToolCallRow | undefined;
  let active: ToolCallRow | undefined;
  let failed: ToolCallRow | undefined;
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
    if (toolCallPresentationStatus(row) === "error") failed = row;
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
  // 单个待审批或待回答的步骤也要展开，时刻筛选不能遮住真实交互。
  if (!current || (count < 2 && !failed && !reportedExit && !requiresAttention)) return undefined;
  return {
    action: conversationWorkOperation(current),
    status: toolCallPresentationStatus(current),
    requiresAttention,
    reportedExit,
    failure: failed && failed !== current ? conversationWorkOperation(failed) : undefined,
  };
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
