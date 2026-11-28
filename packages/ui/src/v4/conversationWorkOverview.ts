import { extractPlanStepsFromToolInput, isMainAgentToolProjectionSource } from "@lcode/shared";
import type { ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import type { AssistantWorkRow } from "./conversationTurnFlowItems.js";
import { toolCallPresentationStatus } from "./toolCallPresentationStatus.js";

function operation(row: ToolCallRow): string {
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
      result = { name: match[1]!.trim(), code: match[2]!, source: operation(row) };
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
  if (!current || (count < 2 && !failed && !reportedExit)) return undefined;
  return {
    action: operation(current),
    status: toolCallPresentationStatus(current),
    requiresAttention,
    reportedExit,
    failure: failed && failed !== current ? operation(failed) : undefined,
  };
}

export function conversationLiveWorkAction(rows: readonly AssistantWorkRow[]) {
  let latestCalled: ToolCallRow | undefined;
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index];
    if (
      row?.kind !== "toolCall" ||
      row.backgrounded ||
      row.toolName === "TodoWrite" ||
      row.toolName === "AskUserQuestion" ||
      row.toolName === "ExitPlanMode" ||
      !isMainAgentToolProjectionSource(row.input, row.display)
    )
      continue;

    // 活跃工具优先于较晚结束的并行工具，尚未开始和背景行不能冒充当前动作。
    if (row.status === "running") return { name: operation(row), running: true };
    if (row.status === "success") latestCalled ??= row;
  }
  return latestCalled && { name: operation(latestCalled), running: false };
}

interface WorkPhase {
  title?: string;
  rows: AssistantWorkRow[];
}

export function conversationWorkPhases(rows: readonly AssistantWorkRow[]): WorkPhase[] {
  const phases: WorkPhase[] = [];
  let phase: WorkPhase = { rows: [] };
  let activeId: string | undefined;
  for (const row of rows) {
    if (
      row.kind === "toolCall" &&
      row.toolName === "TodoWrite" &&
      row.status === "success" &&
      isMainAgentToolProjectionSource(row.input, row.display)
    ) {
      const steps = extractPlanStepsFromToolInput({ title: row.toolName, input: row.input });
      const active = steps?.filter((step) => step.status === "in_progress");
      // 使用这一刻的唯一活动项。旧数据、子任务或歧义快照不能用来反推前面的阶段。
      const next = active?.length === 1 ? active[0] : undefined;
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
