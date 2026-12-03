import assert from "node:assert/strict";
import test from "node:test";
import type {
  AssistantTextRow,
  ConversationRow,
  TimelineMarkerRow,
  ToolCallRow,
  TurnHeaderRow,
  UserInputRow,
} from "@lcode/shared/lcode-protocol-v4";
import { buildConversationTurnRenderUnits } from "./conversationTurnRenderUnits.js";

function makeHeader(rowId: number, turnId: string, state: TurnHeaderRow["state"]): TurnHeaderRow {
  return {
    rowId,
    createdAt: rowId * 1000,
    createdAtSeq: rowId,
    turnId,
    entityId: turnId,
    kind: "turnHeader",
    origin: "userInput",
    executionKind: "agent",
    state,
    startedAt: rowId * 1000,
    ...(state !== "running" ? { endedAt: rowId * 1000 + 3000 } : {}),
  };
}

function makeUser(rowId: number, turnId: string, text: string): UserInputRow {
  return {
    rowId,
    createdAt: rowId * 1000,
    createdAtSeq: rowId,
    turnId,
    entityId: `user-${rowId}`,
    kind: "userInput",
    origin: "realUser",
    text,
  };
}

function makeAssistantText(
  rowId: number,
  turnId: string,
  text: string,
  actions?: AssistantTextRow["actions"],
): AssistantTextRow {
  return {
    rowId,
    createdAt: rowId * 1000,
    createdAtSeq: rowId,
    turnId,
    entityId: `asst-${rowId}`,
    kind: "assistantText",
    state: "complete",
    text,
    ...(actions ? { actions } : {}),
  };
}

function makeTool(
  rowId: number,
  turnId: string,
  toolName: string,
  status: ToolCallRow["status"] = "success",
): ToolCallRow {
  return {
    rowId,
    createdAt: rowId * 1000,
    createdAtSeq: rowId,
    turnId,
    entityId: `tool-${rowId}`,
    kind: "toolCall",
    toolCallId: `call-${rowId}`,
    toolName,
    status,
    inputText: "",
    input: { file_path: `src/file-${rowId}.ts` },
  };
}

function makeCompactMarker(
  rowId: number,
  turnId: string,
  status: "running" | "success" | "failed",
): TimelineMarkerRow {
  return {
    rowId,
    createdAt: rowId * 1000,
    createdAtSeq: rowId,
    turnId,
    entityId: `compact-${rowId}`,
    kind: "timelineMarker",
    lane: "assistantWork",
    marker: { type: "compact", origin: "auto", status },
  };
}

test("L07: interrupted/upgraded/compact-stopped turns keep mid-turn narration and subsequent tools folded inside Collapsible", () => {
  const rows: ConversationRow[] = [
    // Turn 0：复现 sess_01a23a1a，旧快照给中途旁白挂了 canRetry，后紧跟多条工具并被中断
    makeHeader(1, "turn-0", "completedInterrupted"),
    makeUser(2, "turn-0", "按方案实施"),
    makeTool(3, "turn-0", "Read"),
    makeAssistantText(4, "turn-0", "现在把参数接入各个解析器：", { canRetry: true }),
    makeTool(5, "turn-0", "Edit"),
    makeTool(6, "turn-0", "Edit"),
    makeTool(7, "turn-0", "Bash"),

    // Turn 1：在上下文压缩期间被停止，已有工具概览
    makeHeader(10, "turn-1", "completedInterrupted"),
    makeUser(11, "turn-1", "继续"),
    makeTool(12, "turn-1", "Read"),
    makeTool(13, "turn-1", "Bash"),
    makeCompactMarker(14, "turn-1", "failed"),

    // Turn 2：最新轮次在多步执行后手动停止（无最终正文）
    makeHeader(20, "turn-2", "completedInterrupted"),
    makeUser(21, "turn-2", "继续收尾"),
    makeTool(22, "turn-2", "Read"),
    makeTool(23, "turn-2", "Edit"),
  ];

  const units = buildConversationTurnRenderUnits(rows, {
    sessionPhase: "completedInterrupted",
  });
  assert.equal(units.length, 3);

  // Turn 0：中途旁白不得外置，后续 3 条工具必须折叠进 assistantHistoryRows，不得漏入 assistantFollowingRows
  assert.equal(units[0]!.latestAssistantTextRow, undefined);
  assert.deepEqual(units[0]!.assistantFollowingRows, []);
  assert.deepEqual(
    units[0]!.assistantHistoryRows.map((row) => row.rowId),
    [3, 4, 5, 6, 7],
  );
  assert.equal(units[0]!.assistantHistoryDefaultOpen, false);

  // Turn 1（压缩中断历史轮）与 Turn 2（最新多步中断轮）均默认折叠收口
  assert.equal(units[1]!.assistantHistoryDefaultOpen, false);
  assert.deepEqual(units[1]!.assistantFollowingRows, []);
  assert.equal(units[2]!.assistantHistoryDefaultOpen, false);
  assert.deepEqual(units[2]!.assistantFollowingRows, []);
});

test("L07: pendingApproval stays open, single-row compact interrupt folds once superseded, and ExitPlanMode tail stays intact", () => {
  const approvalTurn = buildConversationTurnRenderUnits(
    [
      makeHeader(1, "turn-approval", "running"),
      makeUser(2, "turn-approval", "执行命令"),
      makeTool(3, "turn-approval", "Read"),
      makeTool(4, "turn-approval", "Bash", "pendingApproval"),
    ],
    { sessionPhase: "running" },
  );
  assert.equal(approvalTurn[0]!.assistantHistoryDefaultOpen, true);

  // 仅单条压缩标记的最新中断轮默认可见；一旦被新轮次取代则默认收起
  const singleCompactLast = buildConversationTurnRenderUnits(
    [
      makeHeader(1, "turn-compact", "completedInterrupted"),
      makeUser(2, "turn-compact", "整理上下文"),
      makeCompactMarker(3, "turn-compact", "failed"),
    ],
    { sessionPhase: "completedInterrupted" },
  );
  assert.equal(singleCompactLast[0]!.assistantHistoryDefaultOpen, true);

  const singleCompactHistorical = buildConversationTurnRenderUnits(
    [
      makeHeader(1, "turn-compact", "completedInterrupted"),
      makeUser(2, "turn-compact", "整理上下文"),
      makeCompactMarker(3, "turn-compact", "failed"),
      makeHeader(4, "turn-next", "completedSuccess"),
      makeUser(5, "turn-next", "继续"),
      makeAssistantText(6, "turn-next", "已完成。", { canFork: true, canRetry: true }),
    ],
    { sessionPhase: "completedSuccess" },
  );
  assert.equal(singleCompactHistorical[0]!.assistantHistoryDefaultOpen, false);
  assert.equal(singleCompactHistorical[1]!.latestAssistantTextRow?.rowId, 6);

  // 计划模式收尾（assistantText 后仅跟 ExitPlanMode）仍保持正文外置与尾卡原位渲染
  const planTurn = buildConversationTurnRenderUnits(
    [
      makeHeader(1, "turn-plan", "completedSuccess"),
      makeUser(2, "turn-plan", "制定方案"),
      makeTool(3, "turn-plan", "Read"),
      makeAssistantText(4, "turn-plan", "这是实现方案：", { canFork: true }),
      makeTool(5, "turn-plan", "ExitPlanMode"),
    ],
    { sessionPhase: "completedSuccess" },
  );
  assert.equal(planTurn[0]!.latestAssistantTextRow?.rowId, 4);
  assert.deepEqual(
    planTurn[0]!.assistantHistoryRows.map((row) => row.rowId),
    [3],
  );
  assert.deepEqual(
    planTurn[0]!.assistantFollowingRows.map((row) => row.rowId),
    [5],
  );
});
