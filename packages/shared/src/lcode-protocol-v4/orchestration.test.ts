import assert from "node:assert/strict";
import test from "node:test";
import { commandPayloadSchemas } from "./command.js";
import { taskOrchestrationSchema, orchestrationProposal } from "./orchestration.js";

const api = {
  id: "api",
  kind: "agent",
  task: "test",
  role: "backend",
  selection: { providerId: "p", modelId: "m", options: { speed: "high" } },
};
const plan = { mode: "steps", stages: [[api], [{ id: "qa", kind: "main", task: "check" }]] };
test("dispatch survives first and subsequent command validation", () => {
  const input = { text: "run", orchestration: plan };
  assert.deepEqual(commandPayloadSchemas.sendText.parse(input), input);
  assert.deepEqual(
    commandPayloadSchemas.createSession.parse({ workspaceId: "w", firstInput: input }).firstInput,
    input,
  );
  assert.equal(taskOrchestrationSchema.safeParse({ mode: "auto", stages: [] }).success, true);
});
test("reject duplicate, empty, misdirected, privileged or out of budget assignments", () => {
  for (const stages of [
    [],
    [[]],
    [[api, api]],
    [[{ ...api, kind: "main" }]],
    [[{ ...api, retries: 6 }]],
    [[{ ...api, credentials: "invalid" }]],
    [[{ ...api, task: " " }]],
  ]) {
    assert.equal(taskOrchestrationSchema.safeParse({ ...plan, stages }).success, false);
  }
});
test("model proposal is parsed only as an explicit draft, never an execution command", () => {
  const fence = "```lcode-orchestration\n";
  assert.deepEqual(orchestrationProposal(fence + JSON.stringify(plan) + "\n```"), plan);
  assert.equal(orchestrationProposal(JSON.stringify(plan)), undefined);
  assert.equal(orchestrationProposal(fence + "{}\n```"), undefined);
});

test("control commands cannot mix scopes or carry stale-free attempts", () => {
  const control = commandPayloadSchemas.controlOrchestratedSubagent;
  const identity = { agentId: "child", childSessionId: "session", expectedAttempt: "attempt" };
  for (const payload of [
    { action: "retry" },
    { action: "stop" },
    { action: "switch", selection: api.selection },
    { action: "supplement", message: "new info" },
  ]) {
    assert.equal(control.safeParse({ ...identity, ...payload }).success, true);
    assert.equal(
      control.safeParse({ ...identity, ...payload, expectedAttempt: "" }).success,
      false,
    );
  }
  for (const payload of [
    { action: "switch" },
    { action: "stop", selection: api.selection },
    { action: "supplement", message: "new", selection: api.selection },
    { action: "retry", role: "intruder" },
  ]) {
    assert.equal(control.safeParse({ ...identity, ...payload }).success, false);
  }
});
