import type {
  ConversationRow,
  OrchestrationTask,
  SubagentRow,
  TaskOrchestration,
  ToolCallRow,
  TurnHeaderRow,
  UserInputRow,
  WorkflowRunState,
} from "@lcode/shared/lcode-protocol-v4";
import type { WorkflowRunCardSummary } from "@/features/tool-calls/core/shared.js";
import { buildWorkflowRunByToolCallId } from "./workflowRunCardJoin.js";

export type OrchestrationTaskLiveStatus = "waiting" | "running" | "done" | "failed" | "cancelled";

export interface OrchestrationTaskLiveEntry {
  task: OrchestrationTask;
  stageIndex: number;
  status: OrchestrationTaskLiveStatus;
  subagentRow?: SubagentRow;
  workflowSummary?: WorkflowRunCardSummary;
  workflowToolCallId?: string;
  summaryText?: string;
  startedAt?: number;
  endedAt?: number;
}

export interface TurnOrchestrationProgress {
  turnId: string;
  plan: TaskOrchestration;
  stages: OrchestrationTaskLiveEntry[][];
  byTaskId: ReadonlyMap<string, OrchestrationTaskLiveEntry>;
  totalCount: number;
  doneCount: number;
  runningCount: number;
  failedCount: number;
  cancelledCount: number;
  activeStageIndex: number;
  overallStatus: OrchestrationTaskLiveStatus;
}

function parseWorkflowOrchestrationTaskId(row: ToolCallRow): string | null {
  if (row.toolName !== "CreateWorkflow" || !row.inputText) return null;
  try {
    const parsed: unknown = JSON.parse(row.inputText);
    if (
      parsed &&
      typeof parsed === "object" &&
      "orchestrationTaskId" in parsed &&
      typeof parsed.orchestrationTaskId === "string" &&
      parsed.orchestrationTaskId.trim()
    ) {
      return parsed.orchestrationTaskId.trim();
    }
  } catch {
    // 非法或流式半截 JSON 参数时忽略，等完整落位后再关联。
    return null;
  }
  return null;
}

function mapSubagentStatus(status: SubagentRow["status"]): OrchestrationTaskLiveStatus {
  if (status === "running") return "running";
  if (status === "success") return "done";
  if (status === "cancelled") return "cancelled";
  return "failed";
}

function mapWorkflowStatus(
  summary: WorkflowRunCardSummary | undefined,
  toolCall: ToolCallRow | undefined,
  turnState: TurnHeaderRow["state"] | undefined,
): OrchestrationTaskLiveStatus {
  if (summary) {
    if (summary.status === "completed") return "done";
    if (summary.status === "errored") return "failed";
    if (summary.status === "stopped") return "cancelled";
    return "running";
  }
  if (!toolCall) return "waiting";
  if (toolCall.status === "error") return "failed";
  if (toolCall.status === "cancelled") return "cancelled";
  if (
    toolCall.status === "running" ||
    toolCall.status === "inputStreaming" ||
    toolCall.status === "pendingApproval"
  ) {
    return "running";
  }
  return turnState === "completedSuccess" ? "done" : "running";
}

/**
 * 纯函数投影：将单轮的 TaskOrchestration 与该轮真实的 TurnHeader / Subagent / CreateWorkflow 行
 * 关联为实时步骤进度。desktop-continuous 实时流与 web-remote-replayable 冷水合共用同一推导。
 */
export function projectTurnOrchestrationProgress(params: {
  turnId: string;
  plan: TaskOrchestration;
  turnHeader?: TurnHeaderRow;
  workRows: readonly ConversationRow[];
  workflowRunByToolCallId?: ReadonlyMap<string, WorkflowRunCardSummary>;
}): TurnOrchestrationProgress {
  const { turnId, plan, turnHeader, workRows, workflowRunByToolCallId } = params;
  const latestSubagentByTaskId = new Map<string, SubagentRow>();
  const latestWorkflowCallByTaskId = new Map<string, ToolCallRow>();

  for (const row of workRows) {
    if (row.kind === "subagent" && row.orchestration?.id) {
      latestSubagentByTaskId.set(row.orchestration.id, row);
    } else if (row.kind === "toolCall") {
      const taskId = parseWorkflowOrchestrationTaskId(row);
      if (taskId) latestWorkflowCallByTaskId.set(taskId, row);
    }
  }

  const turnState = turnHeader?.state;
  // 第一遍先算 agent / workflow 真实回执，供 main 阶段依据后续阶段启动事实准确推断状态。
  const rawStages: OrchestrationTaskLiveEntry[][] = plan.stages.map((stage, stageIndex) =>
    stage.map((task) => {
      if (task.kind === "agent") {
        const subagentRow = latestSubagentByTaskId.get(task.id);
        if (subagentRow) {
          return {
            task,
            stageIndex,
            status: mapSubagentStatus(subagentRow.status),
            subagentRow,
            summaryText: subagentRow.summaryText,
            startedAt: subagentRow.startedAt,
            endedAt: subagentRow.endedAt,
          };
        }
        return {
          task,
          stageIndex,
          status: turnState === "completedSuccess" ? "done" : "waiting",
        };
      }
      if (task.kind === "workflow") {
        const toolCall = latestWorkflowCallByTaskId.get(task.id);
        const summary = toolCall ? workflowRunByToolCallId?.get(toolCall.toolCallId) : undefined;
        return {
          task,
          stageIndex,
          status: toolCall
            ? mapWorkflowStatus(summary, toolCall, turnState)
            : turnState === "completedSuccess"
              ? "done"
              : "waiting",
          ...(summary ? { workflowSummary: summary } : {}),
          ...(toolCall ? { workflowToolCallId: toolCall.toolCallId } : {}),
          ...(toolCall?.startedAt ? { startedAt: toolCall.startedAt } : {}),
          ...(toolCall?.endedAt ? { endedAt: toolCall.endedAt } : {}),
        };
      }
      return {
        task,
        stageIndex,
        status: "waiting",
      };
    }),
  );

  // 第二遍推导 main 任务状态
  for (let stageIndex = 0; stageIndex < rawStages.length; stageIndex += 1) {
    const priorDone = rawStages
      .slice(0, stageIndex)
      .every((group) => group.every((entry) => entry.status === "done"));
    const laterStarted = rawStages
      .slice(stageIndex + 1)
      .some((group) => group.some((entry) => entry.status !== "waiting"));

    for (const entry of rawStages[stageIndex]!) {
      if (entry.task.kind !== "main") continue;
      if (turnState === "completedSuccess" || laterStarted) {
        entry.status = "done";
      } else if (priorDone || plan.mode === "auto") {
        if (turnState === "failed") entry.status = "failed";
        else if (turnState === "completedInterrupted") entry.status = "cancelled";
        else if (turnState === "running") entry.status = "running";
      }
    }
  }

  const byTaskId = new Map<string, OrchestrationTaskLiveEntry>();
  let totalCount = 0;
  let doneCount = 0;
  let runningCount = 0;
  let failedCount = 0;
  let cancelledCount = 0;

  for (const stage of rawStages) {
    for (const entry of stage) {
      byTaskId.set(entry.task.id, entry);
      totalCount += 1;
      if (entry.status === "done") doneCount += 1;
      else if (entry.status === "running") runningCount += 1;
      else if (entry.status === "failed") failedCount += 1;
      else if (entry.status === "cancelled") cancelledCount += 1;
    }
  }

  const activeStageIndex = Math.max(
    0,
    (() => {
      const hot = rawStages.findIndex((stage) =>
        stage.some((entry) => entry.status === "running" || entry.status === "failed"),
      );
      if (hot >= 0) return hot;
      const pending = rawStages.findIndex((stage) =>
        stage.some((entry) => entry.status === "waiting"),
      );
      if (pending >= 0) return pending;
      return Math.max(0, rawStages.length - 1);
    })(),
  );

  const overallStatus: OrchestrationTaskLiveStatus =
    failedCount > 0 && runningCount === 0
      ? "failed"
      : runningCount > 0 || turnState === "running"
        ? "running"
        : doneCount === totalCount && totalCount > 0
          ? "done"
          : cancelledCount > 0 || turnState === "completedInterrupted"
            ? "cancelled"
            : "waiting";

  return {
    turnId,
    plan,
    stages: rawStages,
    byTaskId,
    totalCount,
    doneCount,
    runningCount,
    failedCount,
    cancelledCount,
    activeStageIndex,
    overallStatus,
  };
}

/**
 * 从完整会话快照窗口提取最新真实用户轮次（origin === "realUser"）的非空任务编排进度，
 * 供右上角状态面板联动展示。
 *
 * 修复原因：此前倒序扫描整个 rows 窗口抓任意历史 orchestration，用户取消任务编排并
 * 发起新一轮普通对话后，右上角仍长期死锁在上一轮的「任务编排 · 全部完成」。
 * 修复依据：先定位最新一轮真实用户输入所在的 turnId（同轮 guided 引导不覆盖，后台结果
 * 等非 realUser 合成轮次不打断当前编排展示），仅当该最新真实轮次本身带有非空编排时
 * 才投影进度，确保 desktop-continuous 实时流与 web-remote-replayable 冷恢复严格一致。
 */
export function selectSessionOrchestrationProgress(params: {
  rows?: readonly ConversationRow[];
  workflowRuns?: readonly WorkflowRunState[];
}): TurnOrchestrationProgress | null {
  const { rows, workflowRuns } = params;
  if (!rows?.length) return null;

  let latestRealUserTurnId: string | null = null;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row?.kind === "userInput" && row.origin === "realUser") {
      latestRealUserTurnId = row.turnId;
      break;
    }
  }
  if (!latestRealUserTurnId) return null;

  let latestOrchestrationPlan: TaskOrchestration | null = null;
  let turnHeader: TurnHeaderRow | undefined;
  const workRows: ConversationRow[] = [];
  for (const row of rows) {
    if (row.turnId !== latestRealUserTurnId) continue;
    if (row.kind === "turnHeader") {
      turnHeader = row;
    } else if (
      row.kind === "userInput" &&
      row.orchestration &&
      row.orchestration.stages.length > 0
    ) {
      latestOrchestrationPlan = row.orchestration;
    } else if (row.kind === "subagent" || row.kind === "toolCall") {
      workRows.push(row);
    }
  }
  if (!latestOrchestrationPlan) return null;

  const workflowRunByToolCallId = buildWorkflowRunByToolCallId(workflowRuns);

  return projectTurnOrchestrationProgress({
    turnId: latestRealUserTurnId,
    plan: latestOrchestrationPlan,
    turnHeader,
    workRows,
    workflowRunByToolCallId,
  });
}

/** 为单轮 TurnGroup 统一提取「是否等待提案」与「非空编排实时进度」。 */
export function resolveTurnOrchestrationContext(params: {
  visibleUserRows: readonly UserInputRow[];
  turnId: string;
  turnHeader?: TurnHeaderRow;
  workRows: readonly ConversationRow[];
  workflowRunByToolCallId?: ReadonlyMap<string, WorkflowRunCardSummary>;
}): {
  expectingOrchestrationProposal: boolean;
  turnOrchestrationProgress?: TurnOrchestrationProgress;
} {
  const { visibleUserRows, turnId, turnHeader, workRows, workflowRunByToolCallId } = params;
  const expectingOrchestrationProposal = visibleUserRows.some(
    (row) => row.orchestration?.stages.length === 0,
  );
  const orchestratedInput = [...visibleUserRows]
    .reverse()
    .find((row) => row.orchestration && row.orchestration.stages.length > 0);
  if (!orchestratedInput?.orchestration) {
    return { expectingOrchestrationProposal };
  }
  return {
    expectingOrchestrationProposal,
    turnOrchestrationProgress: projectTurnOrchestrationProgress({
      turnId,
      plan: orchestratedInput.orchestration,
      turnHeader,
      workRows,
      workflowRunByToolCallId,
    }),
  };
}
