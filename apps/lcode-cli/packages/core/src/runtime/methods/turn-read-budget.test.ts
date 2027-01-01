import assert from "node:assert/strict";
import test from "node:test";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import { prepareReadBudget } from "./turn-read-budget.js";
import {
  createRuntimeAssistantEntry,
  createRuntimeToolResultEntry,
  createRuntimeUserEntry,
  MessageHistoryImpl,
  systemReminderAttachmentEntry,
} from "../../agent/message-history.js";
import { beginTurnModelRequest } from "./turn-request-projection.js";
import { TurnMachineImpl, type Model } from "../deps.js";
import {
  withTurnRecallOverlaysDetached,
  type RegularTurnLoopState,
  type TurnRequestState,
} from "./turn-loop-state.js";
import type { AgentRuntimeInternal } from "../internal.js";
test("read budget is derived, warns at most once across retry/compact and never consumes recall", () => {
  const entries = [
    {
      kind: "message",
      message: { role: "tool", toolName: "Read", content: "x".repeat(45000) },
      metadata: {},
    },
    { kind: "attachment", content: "memory", metadata: { source: "memory_recall" } },
  ] as RuntimeMessageEntry[];
  const original = structuredClone(entries);
  const first = prepareReadBudget(entries);
  assert.equal(first.budget.readCharacters, 45000);
  assert.match(first.notice!, /round trips/);
  assert.equal(prepareReadBudget(entries, first.noticeIssued).notice, undefined);
  assert.equal(prepareReadBudget([], first.noticeIssued).notice, undefined);
  assert.equal(prepareReadBudget(entries).noticeIssued, true);
  assert.deepEqual(entries, original);
});

test("budget notice pins in place as a cache-stable turn-local overlay without entering persisted/accepted history", () => {
  for (const supportsMidConversationSystem of [true, false]) {
    const entries = [
      createRuntimeUserEntry("task"),
      createRuntimeToolResultEntry("fixture", "Read", "x".repeat(45000), false),
    ];
    const history = new MessageHistoryImpl();
    history.init(entries);
    const state = {
      model: {
        providerId: "fixture",
        modelId: "fixture",
        options: {},
        properties: { supportsMidConversationSystem },
      } as Model,
      turnMachine: new TurnMachineImpl(
        TurnMachineImpl.create(
          "fixture" as never,
          1,
          "task",
          "fixture" as never,
          "fixture" as never,
        ).start(),
      ),
      turnRequestState: { entries, outputTokenContinuationCount: 0 },
    } as RegularTurnLoopState;
    // 单独验证复核提示。默认角色清单会另插一条独立的常驻消息，不能计入这里的三条。
    const runtime = {
      config: { subagents: { enabled: false } },
      messageHistory: history,
    } as AgentRuntimeInternal;
    const initialMachine = state.turnMachine;
    state.fileInvestigation = { pending: "Reading review: recent file revisits" };
    const tools = [{ name: "Read" }];
    const first = beginTurnModelRequest(runtime, state, true, tools);
    assert.match(JSON.stringify(first.messages), /recent file revisits/);
    assert.equal(state.fileInvestigation.pending, undefined);
    assert.doesNotMatch(JSON.stringify(first.recordedMessages), /Reading review/);
    assert.equal(state.turnRequestState.entries.length, 3);
    assert.equal(entries.length, 2);
    assert.equal(history.borrowReadOnlyRuntimeEntries().length, 2);
    assert.equal(state.readBudget?.readCharacters, 45000);

    // 后续步骤追加新 assistant 消息后，read_budget_review 保持原位不变且不重复插入，避免打碎前缀缓存。
    state.turnRequestState.entries = [
      ...state.turnRequestState.entries,
      createRuntimeAssistantEntry("Proceeding to edit."),
    ];
    state.turnMachine = initialMachine;
    const next = beginTurnModelRequest(runtime, state, true, tools);
    assert.equal(next.messages.length, first.messages.length + 1);
    assert.deepEqual(
      next.messages.slice(0, first.messages.length).map((message) => ({
        role: message.role,
        content: message.content,
      })),
      first.messages.map((message) => ({
        role: message.role,
        content: message.content,
      })),
    );
    assert.equal((JSON.stringify(next.messages).match(/recent file revisits/g) ?? []).length, 1);
    assert.doesNotMatch(JSON.stringify(next.recordedMessages), /Reading review/);
    assert.equal(history.borrowReadOnlyRuntimeEntries().length, 2);
  }
});

test("withTurnRecallOverlaysDetached pins read_budget_review on no-op/microcompact and drops it on full compact", async () => {
  const user = createRuntimeUserEntry("task");
  const oldTool = createRuntimeToolResultEntry("old", "Read", "old read", false);
  const recentTool = createRuntimeToolResultEntry("recent", "Read", "recent read", false);
  const memoryOverlay = systemReminderAttachmentEntry("memory_recall", "memory");
  const reviewOverlay = systemReminderAttachmentEntry("read_budget_review", "Reading review");
  const todoOverlay = systemReminderAttachmentEntry("todo_review", "Checklist review");
  const zeroToolOverlay = systemReminderAttachmentEntry("zero_tool_turn", "Tools disabled");
  const requestState: TurnRequestState = {
    branchGeneration: 1,
    entries: [
      user,
      memoryOverlay,
      oldTool,
      recentTool,
      reviewOverlay,
      todoOverlay,
      zeroToolOverlay,
    ],
    outputTokenContinuationCount: 0,
  };

  // 1. 无变化时原样恢复
  await withTurnRecallOverlaysDetached(requestState, async () => {
    assert.deepEqual(requestState.entries, [user, oldTool, recentTool]);
  });
  assert.deepEqual(requestState.entries, [
    user,
    memoryOverlay,
    oldTool,
    recentTool,
    reviewOverlay,
    todoOverlay,
    zeroToolOverlay,
  ]);

  // 2. 微压缩仅替换早期工具结果、保留原锚点 recentTool 时，read_budget_review 原位保留
  const archivedOldTool = createRuntimeToolResultEntry("old", "Read", "[archived]", false);
  await withTurnRecallOverlaysDetached(requestState, async () => {
    requestState.entries = [user, archivedOldTool, recentTool];
  });
  assert.deepEqual(requestState.entries, [
    user,
    memoryOverlay,
    archivedOldTool,
    recentTool,
    reviewOverlay,
    todoOverlay,
    zeroToolOverlay,
  ]);

  // 3. 全量压缩替换了原锚点 recentTool 时，read_budget_review 自动释放，而 memory_recall 照旧恢复
  const compactSummary = createRuntimeUserEntry("compacted summary");
  await withTurnRecallOverlaysDetached(requestState, async () => {
    requestState.entries = [compactSummary];
  });
  assert.deepEqual(requestState.entries, [compactSummary, memoryOverlay]);
});
