import assert from "node:assert/strict";
import test from "node:test";
import type {
  ConversationRow,
  TaskOrchestration,
  WorkflowRunState,
} from "@lcode/shared/lcode-protocol-v4";
import { orchestrationEnUS, orchestrationZhCN } from "@/shared/i18n/locales/orchestration.js";
import {
  projectTurnOrchestrationProgress,
  selectSessionOrchestrationProgress,
} from "./orchestrationProgressModel.js";

const samplePlan: TaskOrchestration = {
  mode: "steps",
  stages: [
    [{ id: "spec", kind: "main", task: "Define contracts" }],
    [
      { id: "api", kind: "agent", role: "backend", task: "Build API" },
      { id: "ui", kind: "agent", role: "frontend", task: "Build UI" },
    ],
    [
      {
        id: "verify",
        kind: "workflow",
        task: "Review diff",
        workflow: { name: "review-diff" },
      },
    ],
  ],
};

test("orchestration i18n dictionaries maintain exact zh-CN and en-US key parity", () => {
  assert.deepEqual(Object.keys(orchestrationZhCN).sort(), Object.keys(orchestrationEnUS).sort());
});

test("projectTurnOrchestrationProgress resolves main, retried subagent, and workflow task states", () => {
  const rows: ConversationRow[] = [
    {
      kind: "turnHeader",
      rowId: 1,
      turnId: "turn-1",
      origin: "userInput",
      state: "running",
      startedAt: 100,
      createdAt: 100,
      createdAtSeq: 1,
    },
    {
      kind: "userInput",
      rowId: 2,
      turnId: "turn-1",
      text: "Run orchestration",
      origin: "realUser",
      orchestration: samplePlan,
      createdAt: 100,
      createdAtSeq: 2,
    },
    // 旧失败尝试随后被新的运行中尝试取代，投影必须采用最新尝试
    {
      kind: "subagent",
      rowId: 3,
      turnId: "turn-1",
      childSessionId: "child-api",
      orchestration: { id: "api", agentId: "a1", attempt: "attempt-1" },
      subagentType: "backend",
      status: "failed",
      summaryText: "transient 429",
      createdAt: 120,
      createdAtSeq: 3,
    },
    {
      kind: "subagent",
      rowId: 4,
      turnId: "turn-1",
      childSessionId: "child-api",
      orchestration: { id: "api", agentId: "a1", attempt: "attempt-2" },
      subagentType: "backend",
      status: "success",
      summaryText: "API ready",
      createdAt: 150,
      createdAtSeq: 4,
    },
    {
      kind: "subagent",
      rowId: 5,
      turnId: "turn-1",
      childSessionId: "child-ui",
      orchestration: { id: "ui", agentId: "a2", attempt: "attempt-1" },
      subagentType: "frontend",
      status: "failed",
      summaryText: "Rate limited",
      createdAt: 160,
      createdAtSeq: 5,
    },
  ];

  const progress = selectSessionOrchestrationProgress({ rows, workflowRuns: [] });
  assert.ok(progress);
  // 步骤 2 已启动，步骤 1 的 main 任务自动判定为 done
  assert.equal(progress.byTaskId.get("spec")?.status, "done");
  assert.equal(progress.byTaskId.get("api")?.status, "done");
  assert.equal(progress.byTaskId.get("api")?.summaryText, "API ready");
  assert.equal(progress.byTaskId.get("ui")?.status, "failed");
  assert.equal(progress.byTaskId.get("verify")?.status, "waiting");
  assert.equal(progress.doneCount, 2);
  assert.equal(progress.failedCount, 1);
  assert.equal(progress.activeStageIndex, 1);
  assert.equal(progress.overallStatus, "failed");
});

test("projectTurnOrchestrationProgress maps CreateWorkflow toolCall to live WorkflowRunState", () => {
  const workflowRuns: WorkflowRunState[] = [
    {
      runId: "wf-run-1",
      toolCallId: "tc-wf-1",
      status: "running",
      actors: [{ siteId: "actor#reviewer", ordinal: 1, status: "running" }],
      nodes: [
        { siteId: "ask#review", ordinal: 1, phase: "settled" },
        { siteId: "ask#confirm", ordinal: 2, phase: "executing" },
      ],
      usage: { spentTokens: 120, nodesUsed: 2 },
      lastEventSequence: 2,
    },
  ];
  const rows: ConversationRow[] = [
    {
      kind: "turnHeader",
      rowId: 10,
      turnId: "turn-2",
      origin: "userInput",
      state: "running",
      startedAt: 100,
      createdAt: 100,
      createdAtSeq: 10,
    },
    {
      kind: "userInput",
      rowId: 11,
      turnId: "turn-2",
      text: "Run all",
      origin: "realUser",
      orchestration: samplePlan,
      createdAt: 100,
      createdAtSeq: 11,
    },
    {
      kind: "subagent",
      rowId: 12,
      turnId: "turn-2",
      childSessionId: "c1",
      orchestration: { id: "api", agentId: "a1", attempt: "1" },
      subagentType: "backend",
      status: "success",
      summaryText: "done",
      createdAt: 110,
      createdAtSeq: 12,
    },
    {
      kind: "subagent",
      rowId: 13,
      turnId: "turn-2",
      childSessionId: "c2",
      orchestration: { id: "ui", agentId: "a2", attempt: "1" },
      subagentType: "frontend",
      status: "success",
      summaryText: "done",
      createdAt: 120,
      createdAtSeq: 13,
    },
    {
      kind: "toolCall",
      rowId: 14,
      turnId: "turn-2",
      toolCallId: "tc-wf-1",
      toolName: "CreateWorkflow",
      inputText: JSON.stringify({ orchestrationTaskId: "verify", name: "review-diff" }),
      status: "running",
      startedAt: 200,
      createdAt: 200,
      createdAtSeq: 14,
    },
  ];

  const live = selectSessionOrchestrationProgress({ rows, workflowRuns });
  assert.ok(live);
  assert.equal(live.byTaskId.get("verify")?.status, "running");
  assert.equal(live.byTaskId.get("verify")?.workflowSummary?.runId, "wf-run-1");
  assert.equal(live.activeStageIndex, 2);
  assert.equal(live.overallStatus, "running");

  const completed = projectTurnOrchestrationProgress({
    turnId: "turn-2",
    plan: samplePlan,
    turnHeader: {
      kind: "turnHeader",
      rowId: 10,
      turnId: "turn-2",
      origin: "userInput",
      state: "completedSuccess",
      startedAt: 100,
      createdAt: 100,
      createdAtSeq: 10,
    },
    workRows: rows.filter((r) => r.kind === "subagent" || r.kind === "toolCall"),
    workflowRunByToolCallId: new Map([
      ["tc-wf-1", { runId: "wf-run-1", status: "completed", nodesSettled: 2, nodesTotal: 2 }],
    ]),
  });
  assert.equal(completed.overallStatus, "done");
  assert.equal(completed.doneCount, 4);
});

test("selectSessionOrchestrationProgress clears stale orchestration after a follow-up normal realUser turn", () => {
  const rows: ConversationRow[] = [
    {
      kind: "turnHeader",
      rowId: 1,
      turnId: "turn-orch",
      origin: "userInput",
      state: "completedSuccess",
      startedAt: 100,
      createdAt: 100,
      createdAtSeq: 1,
    },
    {
      kind: "userInput",
      rowId: 2,
      turnId: "turn-orch",
      text: "Release v6.7.2",
      origin: "realUser",
      orchestration: samplePlan,
      createdAt: 100,
      createdAtSeq: 2,
    },
    {
      kind: "turnHeader",
      rowId: 3,
      turnId: "turn-normal",
      origin: "userInput",
      state: "running",
      startedAt: 200,
      createdAt: 200,
      createdAtSeq: 3,
    },
    {
      kind: "userInput",
      rowId: 4,
      turnId: "turn-normal",
      text: "Release v6.7.3 without orchestration",
      origin: "realUser",
      createdAt: 200,
      createdAtSeq: 4,
    },
  ];

  assert.equal(selectSessionOrchestrationProgress({ rows, workflowRuns: [] }), null);
});

test("selectSessionOrchestrationProgress clears stale orchestration when latest realUser turn is an empty proposal draft", () => {
  const rows: ConversationRow[] = [
    {
      kind: "turnHeader",
      rowId: 1,
      turnId: "turn-orch",
      origin: "userInput",
      state: "completedSuccess",
      startedAt: 100,
      createdAt: 100,
      createdAtSeq: 1,
    },
    {
      kind: "userInput",
      rowId: 2,
      turnId: "turn-orch",
      text: "Done orchestration",
      origin: "realUser",
      orchestration: samplePlan,
      createdAt: 100,
      createdAtSeq: 2,
    },
    {
      kind: "turnHeader",
      rowId: 3,
      turnId: "turn-proposal",
      origin: "userInput",
      state: "running",
      startedAt: 200,
      createdAt: 200,
      createdAtSeq: 3,
    },
    {
      kind: "userInput",
      rowId: 4,
      turnId: "turn-proposal",
      text: "Draft next plan",
      origin: "realUser",
      orchestration: { mode: "auto", stages: [] },
      createdAt: 200,
      createdAtSeq: 4,
    },
  ];

  assert.equal(selectSessionOrchestrationProgress({ rows, workflowRuns: [] }), null);
});

test("selectSessionOrchestrationProgress keeps active orchestration across same-turn guided steer and backgroundResult turns", () => {
  const rows: ConversationRow[] = [
    {
      kind: "turnHeader",
      rowId: 1,
      turnId: "turn-orch",
      origin: "userInput",
      state: "running",
      startedAt: 100,
      createdAt: 100,
      createdAtSeq: 1,
    },
    {
      kind: "userInput",
      rowId: 2,
      turnId: "turn-orch",
      text: "Run orchestration",
      origin: "realUser",
      orchestration: samplePlan,
      createdAt: 100,
      createdAtSeq: 2,
    },
    {
      kind: "userInput",
      rowId: 3,
      turnId: "turn-orch",
      text: "Focus on API first",
      origin: "realUser",
      guided: true,
      createdAt: 120,
      createdAtSeq: 3,
    },
    {
      kind: "subagent",
      rowId: 4,
      turnId: "turn-orch",
      childSessionId: "child-api",
      orchestration: { id: "api", agentId: "a1", attempt: "1" },
      subagentType: "backend",
      status: "running",
      summaryText: "Working",
      createdAt: 130,
      createdAtSeq: 4,
    },
    {
      kind: "turnHeader",
      rowId: 5,
      turnId: "turn-bg",
      origin: "backgroundResult",
      state: "completedSuccess",
      startedAt: 140,
      createdAt: 140,
      createdAtSeq: 5,
    },
    {
      kind: "userInput",
      rowId: 6,
      turnId: "turn-bg",
      text: "Background result delivered",
      origin: "backgroundResult",
      createdAt: 140,
      createdAtSeq: 6,
    },
  ];

  const progress = selectSessionOrchestrationProgress({ rows, workflowRuns: [] });
  assert.ok(progress);
  assert.equal(progress.turnId, "turn-orch");
  assert.equal(progress.overallStatus, "running");
  assert.equal(progress.byTaskId.get("api")?.status, "running");
});
