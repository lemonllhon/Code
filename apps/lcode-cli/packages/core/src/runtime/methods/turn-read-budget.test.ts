import assert from "node:assert/strict";
import test from "node:test";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import { prepareReadBudget } from "./turn-read-budget.js";
import {
  createRuntimeToolResultEntry,
  createRuntimeUserEntry,
  MessageHistoryImpl,
} from "../../agent/message-history.js";
import { beginTurnModelRequest } from "./turn-request-projection.js";
import { TurnMachineImpl, type Model } from "../deps.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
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

test("budget notice uses original provider projection and stays out of persisted/accepted history for both model capabilities", () => {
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
    const runtime = { config: {}, messageHistory: history } as AgentRuntimeInternal;
    const initialMachine = state.turnMachine;
    state.fileInvestigation = { pending: "Reading review: recent file revisits" };
    const first = beginTurnModelRequest(runtime, state);
    assert.match(JSON.stringify(first.messages), /recent file revisits/);
    assert.equal(state.fileInvestigation.pending, undefined);
    assert.doesNotMatch(JSON.stringify(first.recordedMessages), /Reading review/);
    assert.equal(state.turnRequestState.entries, entries);
    assert.equal(history.borrowReadOnlyRuntimeEntries().length, 2);
    assert.equal(state.readBudget?.readCharacters, 45000);
    state.turnMachine = initialMachine;
    const next = beginTurnModelRequest(runtime, state);
    assert.doesNotMatch(JSON.stringify(next.messages), /Reading review/);
  }
});
