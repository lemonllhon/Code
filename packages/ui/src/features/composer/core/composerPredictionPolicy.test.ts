import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationSnapshot } from "@lcode/shared/lcode-protocol-v4";
import {
  composerPredictionBoundary,
  composerPredictionTurnKey,
  hasComposerPredictionTurnBlocker,
} from "./composerPredictionPolicy.js";

function makeSnapshot(overrides: Partial<ConversationSnapshot> = {}): ConversationSnapshot {
  return {
    sessionId: "sess-1",
    control: { phase: "completedSuccess", canStop: false },
    config: { modelSelection: { providerId: "fixture", modelId: "model" } },
    queue: { items: [] },
    pendingInteractions: [],
    pendingCommands: [],
    backgroundWorks: [],
    goal: null,
    rows: {
      window: [
        {
          kind: "turnHeader",
          turnId: "turn-1",
          origin: "userInput",
          executionKind: "agent",
          state: "completedSuccess",
        },
        {
          kind: "assistantText",
          turnId: "turn-1",
          entityId: "assistant-1",
          state: "complete",
          text: "Done.",
        },
      ],
    },
    ...overrides,
  } as unknown as ConversationSnapshot;
}

test("composerPredictionPolicy identifies user agent turn key, blockers, and settled completion boundary", () => {
  const ready = makeSnapshot();
  assert.equal(composerPredictionTurnKey(ready), "turn-1");
  assert.equal(hasComposerPredictionTurnBlocker(ready), false);
  assert.equal(composerPredictionBoundary(ready), "assistant-1");

  // 子智能体仍在运行时：turnKey 仍可跟踪本轮完成资格，但 boundary 必须暂为 null 等待收口。
  const subagentRunning = makeSnapshot({
    subagents: {
      running: [{ sessionId: "child-1" }],
    } as unknown as ConversationSnapshot["subagents"],
  });
  assert.equal(composerPredictionTurnKey(subagentRunning), "turn-1");
  assert.equal(hasComposerPredictionTurnBlocker(subagentRunning), false);
  assert.equal(composerPredictionBoundary(subagentRunning), null);

  // 队列存在待处理项时，标记为会话级 blocker 且无 boundary。
  const queued = makeSnapshot({
    queue: { items: [{ id: "q1" }] } as unknown as ConversationSnapshot["queue"],
  });
  assert.equal(hasComposerPredictionTurnBlocker(queued), true);
  assert.equal(composerPredictionBoundary(queued), null);
});
