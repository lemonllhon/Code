import assert from "node:assert/strict";
import test from "node:test";
import { taskNotificationPayloadSchema } from "@lcode/shared";
import {
  collectPendingInteractionNotificationPayloads,
  collectTerminalTaskNotificationPayloads,
} from "./taskNotificationOrchestrator.ts";

const formatMessage = ({ id }) => id;

function terminalChanges(previous, current) {
  const session = { sessionId: "parent", title: "", phase: "completedSuccess" };
  return collectTerminalTaskNotificationPayloads({
    previousBySessionId: new Map([[session.sessionId, { ...session, ...previous }]]),
    sessions: [{ ...session, ...current }],
    formatMessage,
  }).map((payload) => payload.status);
}

test("waits for all child results and the parent summary even when the running frame is conflated", () => {
  const running = { phase: "running" };
  const child = { completionPending: true, hasBackgroundWork: true };
  const result = { completionPending: true, hasBackgroundWork: false };
  const settled = { completionPending: false };
  assert.deepEqual(terminalChanges(running, child), []);
  assert.deepEqual(terminalChanges(child, result), []);
  assert.deepEqual(terminalChanges(result, running), []);
  assert.deepEqual(terminalChanges(running, settled), ["completed"]);
  assert.deepEqual(terminalChanges(result, settled), ["completed"]);
  assert.deepEqual(terminalChanges(settled, settled), []);
});

test("legacy live workflows block success but a long-lived shell does not", () => {
  const running = { phase: "running" };
  for (const status of ["pending", "running"]) {
    const workflow = { workflowActivity: { runs: [{ status }] } };
    assert.deepEqual(terminalChanges(running, workflow), []);
    assert.deepEqual(terminalChanges(workflow, {}), ["completed"]);
  }
  assert.deepEqual(terminalChanges(running, { hasBackgroundWork: true }), ["completed"]);
  assert.deepEqual(
    terminalChanges(running, { hasBackgroundWork: true, completionPending: false }),
    ["completed"],
  );
});

test("a pending child does not suppress failure or interruption", () => {
  const child = { completionPending: true };
  assert.deepEqual(terminalChanges(child, { ...child, phase: "error" }), ["failed"]);
  assert.deepEqual(terminalChanges(child, { ...child, phase: "completedInterrupted" }), [
    "interrupted",
  ]);
});

test("terminal notifications distinguish success, interruption and failure without replaying a baseline", () => {
  const sessions = ["completedSuccess", "completedInterrupted", "error"].map((phase) => ({
    sessionId: phase,
    title: "",
    phase,
  }));
  const collect = (previous) =>
    collectTerminalTaskNotificationPayloads({
      previousBySessionId: new Map(previous.map((session) => [session.sessionId, session])),
      sessions,
      formatMessage,
    });
  assert.deepEqual(collect([]), []);
  assert.deepEqual(collect(sessions), []);
  const changes = collect(sessions.map((session) => ({ ...session, phase: "running" })));
  assert.deepEqual(
    changes.map((item) => taskNotificationPayloadSchema.parse(item).status),
    ["completed", "interrupted", "failed"],
  );
  assert.equal(changes[1].title, "notification.interrupted");
  assert.equal(changes[1].body, "notification.interrupted");
});

test("plan approval routes independently from other input, permission and settings-only review", () => {
  const inputs = [
    { kind: "permission", summary: "confirm" },
    { kind: "userInput", prompt: "question" },
    { kind: "userInput", toolName: "ExitPlanMode" },
    { kind: "userInput", schema: { interaction: "plan_approval" } },
    { kind: "userInput", schema: { toolName: "ExitPlanMode" } },
    { kind: "workspaceHookReview" },
    { kind: "userInput", prompt: "seen" },
  ];
  const payloads = collectPendingInteractionNotificationPayloads({
    snapshot: {
      sessionId: "fixture",
      meta: { title: "task" },
      pendingInteractions: inputs.map((payload, index) => ({
        interactionId: String(index),
        payload,
      })),
    },
    seenRequestIds: new Set(["6"]),
    formatMessage,
  });
  assert.deepEqual(
    payloads.map((item) => [taskNotificationPayloadSchema.parse(item).status, item.requestId]),
    [
      ["permission_request", "0"],
      ["elicitation_request", "1"],
      ["plan_approval", "2"],
      ["plan_approval", "3"],
      ["plan_approval", "4"],
    ],
  );
});
