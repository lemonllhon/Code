import assert from "node:assert/strict";
import test from "node:test";
import type { ReasoningRow, TimelineMarkerRow, ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import {
  latestFoldedConversationProcessRow,
  resolveWorkSegmentLiveFeedback,
} from "./conversationLiveProcess.js";
import type { AssistantWorkRow } from "./conversationTurnFlowItems.js";
import {
  COMPACTING_PROGRESS_THRESHOLD_MS,
  extractRunningBashTailLine,
  formatCompactTokenCount,
  formatToolOperationLabel,
  formatToolOperationTarget,
  isLiveProcessRowActive,
  resolveCompactingProgress,
  resolveLiveToolSummarySecondaryText,
  resolveSemanticToolKindMessageId,
  resolveSessionActivityDisplay,
} from "./conversationToolLiveSummary.js";
import { conversationWorkOperation } from "./conversationWorkOverview.js";
import {
  conversationHistoryEnUS,
  conversationHistoryZhCN,
} from "../i18n/locales/conversationHistory.js";

function makeTool(
  rowId: number,
  toolName: string,
  input: unknown,
  extra: Partial<ToolCallRow> = {},
): ToolCallRow {
  return {
    kind: "toolCall",
    rowId,
    createdAt: rowId * 1000,
    createdAtSeq: rowId,
    turnId: "turn-1",
    entityId: `tool-${rowId}`,
    toolCallId: `call-${rowId}`,
    status: "running",
    toolName,
    inputText: "",
    input,
    ...extra,
  };
}

function makeCompactMarker(
  rowId: number,
  status: "running" | "success" | "failed",
): TimelineMarkerRow {
  return {
    kind: "timelineMarker",
    rowId,
    createdAt: rowId * 1000,
    createdAtSeq: rowId,
    turnId: "turn-1",
    entityId: `compact-${rowId}`,
    lane: "assistantWork",
    marker: {
      type: "compact",
      origin: "auto",
      status,
    },
  };
}

test("L02: latestFoldedConversationProcessRow prioritizes running compact and goalVerify markers in assistantHistory", () => {
  const previousTool = makeTool(1, "Read", { file_path: "src/app.ts" }, { status: "success" });
  const runningCompact = makeCompactMarker(2, "running");
  const rows: AssistantWorkRow[] = [previousTool, runningCompact];
  const resolved = latestFoldedConversationProcessRow(rows, {}, [
    { kind: "assistantHistory", rows },
  ]);
  assert.equal(resolved, runningCompact);
  assert.equal(isLiveProcessRowActive(runningCompact), true);

  // Completed compact marker does not hijack later completed tool
  const doneCompact = makeCompactMarker(2, "success");
  const doneRows: AssistantWorkRow[] = [previousTool, doneCompact];
  assert.equal(
    latestFoldedConversationProcessRow(doneRows, {}, [
      { kind: "assistantHistory", rows: doneRows },
    ]),
    previousTool,
  );
  assert.equal(isLiveProcessRowActive(doneCompact), false);
});

test("L03: semantic tool operation labels format safe targets and fall back to toolName when arguments are absent", () => {
  assert.equal(
    conversationWorkOperation(makeTool(1, "Read", { file_path: "packages/core/src/turn-loop.ts" })),
    "Read turn-loop.ts",
  );
  assert.equal(
    conversationWorkOperation(makeTool(2, "Edit", { path: "C:\\repo\\src\\compact.ts" })),
    "Edit compact.ts",
  );
  assert.equal(conversationWorkOperation(makeTool(3, "Edit", { description: "" })), "Edit");
  assert.equal(
    conversationWorkOperation(makeTool(4, "Grep", { pattern: "autoCompactIfNeeded" })),
    "Grep autoCompactIfNeeded",
  );
  assert.equal(
    conversationWorkOperation(makeTool(5, "Git", { command: "git status --short" })),
    "Git status",
  );
  assert.equal(
    conversationWorkOperation(makeTool(6, "ReadSessionContext", { topic: "previous failure" })),
    "ReadSessionContext previous failure",
  );
  assert.equal(
    formatToolOperationTarget(
      makeTool(7, "WebFetch", { url: "https://docs.example.com/guide/intro?token=secret" }),
    ),
    "docs.example.com/guide/intro",
  );
  assert.equal(
    formatToolOperationLabel(makeTool(8, "Bash", { description: "Run unit tests" })),
    "Run unit tests",
  );
  assert.equal(
    resolveSemanticToolKindMessageId("ReadSessionContext"),
    "chat.toolCall.kind.sessionContext",
  );
  assert.equal(
    resolveSemanticToolKindMessageId("SessionHistorySearch"),
    "chat.toolCall.kind.sessionHistorySearch",
  );
});

test("L04: extractRunningBashTailLine strips ANSI, picks last non-empty line, truncates, and ignores completed Bash", () => {
  const runningBash = makeTool(
    10,
    "Bash",
    { description: "Build workspace" },
    {
      status: "running",
      output: {
        text: "\u001b[32mCompiling...\u001b[0m\r\n\u001b[1;34mPASS\u001b[0m packages/core/test.ts   \r\n   \r\n",
      },
    },
  );
  assert.equal(extractRunningBashTailLine(runningBash), "PASS packages/core/test.ts");

  const longOutputBash = makeTool(
    11,
    "Bash",
    { description: "Long log" },
    {
      status: "running",
      output: { text: "x".repeat(200) },
    },
  );
  const tail = extractRunningBashTailLine(longOutputBash);
  assert.ok(tail);
  assert.equal(tail.length, 120);
  assert.ok(tail.endsWith("…"));

  const finishedBash = { ...runningBash, status: "success" as const };
  assert.equal(extractRunningBashTailLine(finishedBash), undefined);
});

test("L05: resolveSessionActivityDisplay distinguishes preparing, short wait, >=5s long-context wait, and compacting", () => {
  assert.equal(
    resolveSessionActivityDisplay({ phase: "preparing", startedAt: 1000 }, 2000).messageId,
    "chat.activity.preparing",
  );
  assert.equal(
    resolveSessionActivityDisplay({ phase: "compacting", startedAt: 1000 }, 2000).messageId,
    "chat.activity.compacting",
  );

  // Short context stays ordinary even after 10s
  assert.equal(
    resolveSessionActivityDisplay(
      { phase: "waitingForModel", startedAt: 1000, inputTokens: 32_000 },
      12_000,
    ).messageId,
    "chat.activity.waitingForModel",
  );

  // Long context < 5s schedules waitMsUntilLongContext
  const early = resolveSessionActivityDisplay(
    { phase: "waitingForModel", startedAt: 10_000, inputTokens: 188_400 },
    12_000,
  );
  assert.equal(early.messageId, "chat.activity.waitingForModel");
  assert.equal(early.waitMsUntilLongContext, 3_000);

  // Long context >= 5s shows formatted token count
  const longWait = resolveSessionActivityDisplay(
    { phase: "waitingForModel", startedAt: 10_000, inputTokens: 188_400 },
    16_000,
  );
  assert.equal(longWait.messageId, "chat.activity.waitingForModelLongContext");
  assert.deepEqual(longWait.values, { tokens: "188k" });
  assert.equal(formatCompactTokenCount(1_250_000), "1.3M");
});

test("L02/L05: resolveWorkSegmentLiveFeedback surfaces folded compact marker and waitingForModel without duplicating expanded markers", () => {
  const doneTool = makeTool(1, "Read", { file_path: "src/app.ts" }, { status: "success" });
  const runningCompact = makeCompactMarker(2, "running");
  const contextBase = {
    workspacePath: "/repo",
    theme: "dark" as const,
    codePreviewSettings: {} as never,
  };

  // Collapsed mid-turn compact: showLiveProcess is false (ChatLoading blocked), but folded compact marker still renders
  const compactCollapsed = resolveWorkSegmentLiveFeedback({
    rows: [doneTool, runningCompact],
    flowItems: [{ kind: "assistantHistory", rows: [doneTool, runningCompact] }],
    context: { ...contextBase, sessionActivity: { phase: "compacting", startedAt: 2000 } },
    open: false,
    reviewing: false,
    showLiveProcess: false,
    showMaintenanceLiveProcess: true,
  });
  assert.equal(compactCollapsed.liveRow, runningCompact);
  assert.equal(compactCollapsed.liveActivity, undefined);

  // Expanded compact: marker is already inside CollapsibleContent, so no duplicate activity row
  const compactExpanded = resolveWorkSegmentLiveFeedback({
    rows: [doneTool, runningCompact],
    flowItems: [{ kind: "assistantHistory", rows: [doneTool, runningCompact] }],
    context: { ...contextBase, sessionActivity: { phase: "compacting", startedAt: 2000 } },
    open: true,
    reviewing: false,
    showLiveProcess: false,
    showMaintenanceLiveProcess: true,
  });
  assert.equal(compactExpanded.liveRow, undefined);
  assert.equal(compactExpanded.liveActivity, undefined);

  // Collapsed between tool steps: waitingForModel supersedes completed tool row
  const waitingAfterTool = resolveWorkSegmentLiveFeedback({
    rows: [doneTool],
    flowItems: [{ kind: "assistantHistory", rows: [doneTool] }],
    context: {
      ...contextBase,
      sessionActivity: { phase: "waitingForModel", startedAt: 3000, inputTokens: 188_000 },
    },
    open: false,
    reviewing: false,
    showLiveProcess: true,
    showMaintenanceLiveProcess: true,
  });
  assert.equal(waitingAfterTool.liveRow, undefined);
  assert.equal(waitingAfterTool.liveActivity?.phase, "waitingForModel");

  // Expanded work phases: waitingForModel must also suppress stale completed expandedLiveRow preview
  const waitingExpandedAfterTool = resolveWorkSegmentLiveFeedback({
    rows: [doneTool],
    flowItems: [{ kind: "assistantHistory", rows: [doneTool] }],
    context: {
      ...contextBase,
      sessionActivity: { phase: "waitingForModel", startedAt: 3000, inputTokens: 132_000 },
    },
    open: true,
    reviewing: false,
    showLiveProcess: true,
    showMaintenanceLiveProcess: true,
  });
  assert.equal(waitingExpandedAfterTool.expandedLiveRow, undefined);
  assert.equal(waitingExpandedAfterTool.liveActivity?.phase, "waitingForModel");

  // Running tool takes precedence over any stale activity
  const runningTool = makeTool(
    3,
    "Bash",
    { description: "Run tests", command: "pnpm test" },
    { status: "running" },
  );
  const activeTool = resolveWorkSegmentLiveFeedback({
    rows: [runningTool],
    flowItems: [{ kind: "assistantHistory", rows: [runningTool] }],
    context: {
      ...contextBase,
      sessionActivity: { phase: "waitingForModel", startedAt: 3000 },
    },
    open: false,
    reviewing: false,
    showLiveProcess: true,
    showMaintenanceLiveProcess: true,
  });
  assert.equal(activeTool.liveRow, runningTool);
  assert.equal(activeTool.expandedLiveRow, runningTool);
  assert.equal(activeTool.liveActivity, undefined);
});

test("L06: resolveCompactingProgress and resolveSessionActivityDisplay expose elapsed duration and token count after 5s", () => {
  const earlyProgress = resolveCompactingProgress({
    startedAt: 10_000,
    inputTokens: 209_146,
    nowMs: 12_000,
  });
  assert.equal(earlyProgress.showProgress, false);
  assert.equal(earlyProgress.waitMsUntilProgress, COMPACTING_PROGRESS_THRESHOLD_MS - 2_000);

  const earlyActivity = resolveSessionActivityDisplay(
    { phase: "compacting", startedAt: 10_000, inputTokens: 209_146 },
    12_000,
  );
  assert.equal(earlyActivity.messageId, "chat.activity.compacting");
  assert.equal(earlyActivity.waitMsUntilLongContext, 3_000);
  assert.equal(earlyActivity.tickIntervalMs, undefined);

  const longWithTokens = resolveSessionActivityDisplay(
    { phase: "compacting", startedAt: 10_000, inputTokens: 209_146 },
    10_000 + 220_000,
  );
  assert.equal(longWithTokens.messageId, "chat.activity.compactingWithTokensAndElapsed");
  assert.deepEqual(longWithTokens.values, { tokens: "209k" });
  assert.equal(longWithTokens.elapsedMs, 220_000);
  assert.equal(longWithTokens.tickIntervalMs, 1_000);

  const longWithoutTokens = resolveSessionActivityDisplay(
    { phase: "compacting", startedAt: 10_000 },
    10_000 + 18_000,
  );
  assert.equal(longWithoutTokens.messageId, "chat.activity.compactingWithElapsed");
  assert.equal(longWithoutTokens.values, undefined);
  assert.equal(longWithoutTokens.elapsedMs, 18_000);
  assert.equal(longWithoutTokens.tickIntervalMs, 1_000);

  // Verify zh-CN & en-US locale keys exist for both activity row and running compact marker
  for (const key of [
    "chat.activity.compactingWithElapsed",
    "chat.activity.compactingWithTokensAndElapsed",
    "chat.contextCompaction.startedWithElapsed",
    "chat.contextCompaction.startedWithTokensAndElapsed",
    "chat.contextOptimization.startedWithElapsed",
  ] as const) {
    assert.ok(conversationHistoryZhCN[key], `missing zh-CN locale key ${key}`);
    assert.ok(conversationHistoryEnUS[key], `missing en-US locale key ${key}`);
  }
});

test("L07: resolveLiveToolSummarySecondaryText prevents duplicating Grep/search pattern when ExploreChildSummary omits secondaryText", () => {
  const grepRow = makeTool(
    20,
    "Grep",
    { pattern: "^ return \\{|^ \\.\\.\\.|createNetwork\\(|createInventory\\(" },
    { status: "success" },
  );
  const semanticTarget = formatToolOperationTarget(grepRow);
  assert.ok(semanticTarget?.includes("createNetwork"));

  // search 家族的 ExploreChildSummary 已把 pattern 写入 primaryText、secondaryText 为 undefined；
  // 此时必须保持 undefined，不得回退到 semanticTarget 造成同一模式重复展示两次。
  assert.equal(
    resolveLiveToolSummarySecondaryText({ secondaryText: undefined }, undefined, semanticTarget),
    undefined,
  );
  // 共享 summary 自带 secondaryText（如 file-read 相对路径 / shell 命令）时原样保留
  assert.equal(
    resolveLiveToolSummarySecondaryText(
      { secondaryText: "packages/ui/src" },
      undefined,
      semanticTarget,
    ),
    "packages/ui/src",
  );
  // 未命中共享 summary 时（如 Edit/Git/WebFetch）按 path ?? semanticTarget 回退
  assert.equal(
    resolveLiveToolSummarySecondaryText(undefined, "src/app.ts", semanticTarget),
    "src/app.ts",
  );
  assert.equal(
    resolveLiveToolSummarySecondaryText(undefined, undefined, semanticTarget),
    semanticTarget,
  );
});

test("L08: empty streaming reasoning row stays inactive so waitingForModel is not preempted or flashed back to completed tool", () => {
  const doneTool = makeTool(1, "Read", { file_path: "src/app.ts" }, { status: "success" });
  const emptyReasoning: ReasoningRow = {
    kind: "reasoning",
    rowId: 2,
    turnId: "turn-1",
    visibility: "visible",
    createdAt: 2000,
    createdAtSeq: 2,
    text: "   ",
    state: "streaming",
  };
  const visibleReasoning: ReasoningRow = {
    ...emptyReasoning,
    text: "Checking import graph",
  };
  const contextBase = {
    workspacePath: "/repo",
    theme: "dark" as const,
    codePreviewSettings: {} as never,
    messageStreamShowReasoning: true,
  };

  assert.equal(isLiveProcessRowActive(emptyReasoning), false);
  assert.equal(isLiveProcessRowActive(visibleReasoning), true);

  const duringEmptyReasoning = resolveWorkSegmentLiveFeedback({
    rows: [doneTool, emptyReasoning],
    flowItems: [{ kind: "assistantHistory", rows: [doneTool, emptyReasoning] }],
    context: {
      ...contextBase,
      sessionActivity: { phase: "waitingForModel", startedAt: 2000 },
    },
    open: false,
    reviewing: false,
    showLiveProcess: true,
    showMaintenanceLiveProcess: true,
  });
  assert.equal(duringEmptyReasoning.liveActivity?.phase, "waitingForModel");
  assert.equal(duringEmptyReasoning.liveRow, undefined);

  const duringVisibleReasoning = resolveWorkSegmentLiveFeedback({
    rows: [doneTool, visibleReasoning],
    flowItems: [{ kind: "assistantHistory", rows: [doneTool, visibleReasoning] }],
    context: {
      ...contextBase,
      sessionActivity: undefined,
    },
    open: false,
    reviewing: false,
    showLiveProcess: true,
    showMaintenanceLiveProcess: true,
  });
  assert.equal(duringVisibleReasoning.liveActivity, undefined);
  assert.equal(duringVisibleReasoning.liveRow, visibleReasoning);
});
