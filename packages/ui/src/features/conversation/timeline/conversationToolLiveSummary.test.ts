import assert from "node:assert/strict";
import test from "node:test";
import type {
  AssistantTextRow,
  ReasoningRow,
  TimelineMarkerRow,
  ToolCallRow,
} from "@lcode/shared/lcode-protocol-v4";
import {
  latestFoldedConversationProcessRow,
  resolveFoldedNarrationRow,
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
  resolveRunningToolElapsedProgress,
  resolveSemanticToolKindMessageId,
  resolveSessionActivityDisplay,
  TOOL_RUNNING_ELAPSED_THRESHOLD_MS,
} from "./conversationToolLiveSummary.js";
import { conversationWorkOperation } from "./conversationWorkOverview.js";
import {
  conversationHistoryEnUS,
  conversationHistoryZhCN,
} from "@/shared/i18n/locales/conversationHistory.js";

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

test("LSP summaries preserve one-based positions and omit unconfirmed fields", () => {
  const row = makeTool(1, "LSP", {
    operation: "findReferences",
    file_path: "src\\中文文件.ts",
    line: 12,
    character: 19,
  });
  assert.equal(formatToolOperationTarget(row), "中文文件.ts:12:19");
  assert.equal(
    formatToolOperationTarget(makeTool(2, "LSP", { file_path: "src/a.ts", line: 2 })),
    "a.ts",
  );
  assert.equal(formatToolOperationTarget(makeTool(3, "LSP", {})), undefined);
});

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
    conversationWorkOperation(
      makeTool(81, "Outline", { file_path: "crates/execd-builtins/src/outline.rs" }),
    ),
    "Outline outline.rs",
  );
  assert.equal(
    conversationWorkOperation(makeTool(84, "Outline", { query: "DaemonExecutionAdapter" })),
    "Outline DaemonExecutionAdapter",
  );
  assert.equal(
    formatToolOperationLabel(
      makeTool(82, "BashBatch", {
        cmds: ["git status", "git log -n 3"],
        description: "Inspect Git workspace state",
      }),
    ),
    "Inspect Git workspace state",
  );
  assert.equal(
    formatToolOperationLabel(makeTool(83, "BashBatch", { cmds: ["git status", "git diff"] })),
    "BashBatch 2 commands",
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

test("L04/L10: extractRunningBashTailLine prefers live outputPreview, strips ANSI and CR progress, falls back to output, and ignores completed Bash", () => {
  const previewBash = makeTool(
    10,
    "Bash",
    { description: "Build workspace" },
    {
      status: "running",
      outputPreview: {
        text: "\u001b[32mCompiling...\u001b[0m\r\n\u001b[1;34mPASS\u001b[0m packages/core/test.ts   \r\n   \r\n",
        fullText: "Compiling...\nPASS packages/core/test.ts\n",
        totalLines: 2,
        totalBytes: 64,
        linesEstimated: false,
      },
    },
  );
  assert.equal(extractRunningBashTailLine(previewBash), "PASS packages/core/test.ts");

  const crProgressBash = makeTool(
    11,
    "Bash",
    { description: "Typecheck" },
    {
      status: "running",
      outputPreview: {
        text: "Compiling 20%\rCompiling 85%\r",
        fullText: "Compiling 20%\rCompiling 85%\r",
        totalLines: 1,
        totalBytes: 28,
        linesEstimated: false,
      },
    },
  );
  assert.equal(extractRunningBashTailLine(crProgressBash), "Compiling 85%");

  const fallbackOutputBash = makeTool(
    12,
    "Bash",
    { description: "Fallback output" },
    {
      status: "running",
      output: {
        text: "line-1\nfallback-line\n",
      },
    },
  );
  assert.equal(extractRunningBashTailLine(fallbackOutputBash), "fallback-line");

  const longOutputBash = makeTool(
    13,
    "Bash",
    { description: "Long log" },
    {
      status: "running",
      outputPreview: {
        text: "x".repeat(200),
        fullText: "x".repeat(200),
        totalLines: 1,
        totalBytes: 200,
        linesEstimated: false,
      },
    },
  );
  const tail = extractRunningBashTailLine(longOutputBash);
  assert.ok(tail);
  assert.equal(tail.length, 120);
  assert.ok(tail.endsWith("…"));

  const finishedBash = { ...previewBash, status: "success" as const };
  assert.equal(extractRunningBashTailLine(finishedBash), undefined);
});

test("L05/L10: resolveSessionActivityDisplay exposes 1Hz elapsed progress after 5s for preparing, short wait, long-context wait, and compacting", () => {
  const earlyPreparing = resolveSessionActivityDisplay(
    { phase: "preparing", startedAt: 1_000 },
    2_000,
  );
  assert.equal(earlyPreparing.messageId, "chat.activity.preparing");
  assert.equal(earlyPreparing.waitMsUntilLongContext, 4_000);
  assert.equal(earlyPreparing.tickIntervalMs, undefined);

  const longPreparing = resolveSessionActivityDisplay(
    { phase: "preparing", startedAt: 1_000 },
    9_000,
  );
  assert.equal(longPreparing.messageId, "chat.activity.preparingWithElapsed");
  assert.equal(longPreparing.elapsedMs, 8_000);
  assert.equal(longPreparing.tickIntervalMs, 1_000);

  assert.equal(
    resolveSessionActivityDisplay({ phase: "compacting", startedAt: 1000 }, 2000).messageId,
    "chat.activity.compacting",
  );

  // Short context < 5s keeps concise text and schedules 5s threshold wakeup
  const earlyShortWait = resolveSessionActivityDisplay(
    { phase: "waitingForModel", startedAt: 1_000, inputTokens: 32_000 },
    3_000,
  );
  assert.equal(earlyShortWait.messageId, "chat.activity.waitingForModel");
  assert.equal(earlyShortWait.waitMsUntilLongContext, 3_000);
  assert.equal(earlyShortWait.tickIntervalMs, undefined);

  // Short context >= 5s shows elapsed duration with 1s ticker
  const longShortWait = resolveSessionActivityDisplay(
    { phase: "waitingForModel", startedAt: 1_000, inputTokens: 32_000 },
    12_000,
  );
  assert.equal(longShortWait.messageId, "chat.activity.waitingForModelWithElapsed");
  assert.equal(longShortWait.elapsedMs, 11_000);
  assert.equal(longShortWait.tickIntervalMs, 1_000);

  // Long context < 5s schedules waitMsUntilLongContext
  const early = resolveSessionActivityDisplay(
    { phase: "waitingForModel", startedAt: 10_000, inputTokens: 188_400 },
    12_000,
  );
  assert.equal(early.messageId, "chat.activity.waitingForModel");
  assert.equal(early.waitMsUntilLongContext, 3_000);

  // Long context >= 5s shows formatted token count AND elapsed duration with 1s ticker
  const longWait = resolveSessionActivityDisplay(
    { phase: "waitingForModel", startedAt: 10_000, inputTokens: 188_400 },
    16_000,
  );
  assert.equal(longWait.messageId, "chat.activity.waitingForModelLongContextWithElapsed");
  assert.deepEqual(longWait.values, { tokens: "188k" });
  assert.equal(longWait.elapsedMs, 6_000);
  assert.equal(longWait.tickIntervalMs, 1_000);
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

test("L10: resolveRunningToolElapsedProgress gates elapsed display at 5s and locale keys cover all elapsed activity messages", () => {
  assert.deepEqual(
    resolveRunningToolElapsedProgress({ active: false, startedAt: 1_000, nowMs: 20_000 }),
    { showElapsed: false, elapsedMs: 0 },
  );
  assert.deepEqual(resolveRunningToolElapsedProgress({ active: true, nowMs: 20_000 }), {
    showElapsed: false,
    elapsedMs: 0,
  });

  const early = resolveRunningToolElapsedProgress({
    active: true,
    startedAt: 10_000,
    nowMs: 12_500,
  });
  assert.equal(early.showElapsed, false);
  assert.equal(early.waitMsUntilElapsed, TOOL_RUNNING_ELAPSED_THRESHOLD_MS - 2_500);

  const longRunning = resolveRunningToolElapsedProgress({
    active: true,
    fallbackStartedAt: 10_000,
    nowMs: 42_000,
  });
  assert.deepEqual(longRunning, { showElapsed: true, elapsedMs: 32_000 });

  for (const key of [
    "chat.activity.preparingWithElapsed",
    "chat.activity.waitingForModelWithElapsed",
    "chat.activity.waitingForModelLongContextWithElapsed",
    "chat.toolCall.execute.waitingForOutput",
  ] as const) {
    assert.ok(conversationHistoryZhCN[key], `missing zh-CN locale key ${key}`);
    assert.ok(conversationHistoryEnUS[key], `missing en-US locale key ${key}`);
  }
});

test("L12: resolveFoldedNarrationRow ignores whitespace text_start shells and requires running overview without reviewing", () => {
  const prevNarration: AssistantTextRow = {
    kind: "assistantText",
    rowId: 1,
    turnId: "turn-1",
    visibility: "visible",
    createdAt: 1_000,
    createdAtSeq: 1,
    text: "Checking release tags across remotes.",
    state: "complete",
  };
  const emptyOpening: AssistantTextRow = {
    kind: "assistantText",
    rowId: 2,
    turnId: "turn-1",
    visibility: "visible",
    createdAt: 2_000,
    createdAtSeq: 2,
    text: "   \n",
    state: "streaming",
  };
  const tool = makeTool(3, "Bash", { command: "git status" });

  assert.equal(
    resolveFoldedNarrationRow(
      {
        workStatus: { state: "running" },
        overview: { action: "Bash" },
        assistantHistoryRows: [prevNarration, emptyOpening, tool],
      },
      false,
    ),
    prevNarration,
  );
  assert.equal(
    resolveFoldedNarrationRow(
      {
        workStatus: { state: "running" },
        overview: { action: "Bash" },
        assistantHistoryRows: [prevNarration, tool],
      },
      true,
    ),
    undefined,
  );
  assert.equal(
    resolveFoldedNarrationRow(
      {
        workStatus: { state: "completed" },
        overview: { action: "Bash" },
        assistantHistoryRows: [prevNarration, tool],
      },
      false,
    ),
    undefined,
  );
  assert.equal(
    resolveFoldedNarrationRow(
      {
        workStatus: { state: "running" },
        overview: undefined,
        assistantHistoryRows: [prevNarration, tool],
      },
      false,
    ),
    undefined,
  );
});
