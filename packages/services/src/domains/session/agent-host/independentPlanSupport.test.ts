import assert from "node:assert/strict";
import test from "node:test";
import { ensureSubmissionSupport } from "./independentPlanSupport.js";

test("ordinary messages need no handshake, orchestration requires CLI support on both send paths and control", async () => {
  let calls = 0;
  const client = {
    request: async () => {
      calls++;
      return { independentPlanState: true };
    },
  } as unknown as Parameters<typeof ensureSubmissionSupport>[0];
  await ensureSubmissionSupport(client, "sendText", { text: "plain" });
  assert.equal(calls, 0);
  const orchestration = { mode: "auto", stages: [] };
  await assert.rejects(
    ensureSubmissionSupport(client, "sendText", { orchestration }),
    /taskOrchestrationUnsupported/,
  );
  await assert.rejects(
    ensureSubmissionSupport(client, "createSession", { firstInput: { orchestration } }),
    /taskOrchestrationUnsupported/,
  );
  await assert.rejects(
    ensureSubmissionSupport(client, "controlOrchestratedSubagent", {}),
    /taskOrchestrationUnsupported/,
  );
  assert.equal(calls, 1);
  const supported = {
    request: async () => ({ taskOrchestration: true }),
  } as unknown as typeof client;
  await ensureSubmissionSupport(supported, "sendText", { orchestration });
});
