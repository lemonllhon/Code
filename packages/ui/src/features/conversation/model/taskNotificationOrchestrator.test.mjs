import assert from "node:assert/strict";
import test from "node:test";
import { taskNotificationPayloadSchema } from "@lcode/shared";
import {
  collectPendingInteractionNotificationPayloads,
  collectTerminalTaskNotificationPayloads,
} from "./taskNotificationOrchestrator.ts";

const formatMessage = ({ id }) => id;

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
