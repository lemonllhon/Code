import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor } from "./vendor-test-support.ts";

test("agy lease is derived from the original tool owner, including deferred calls", async () => {
  const module = await loadPatchedVendor("agy-cli/index.mjs", [
    "lcodeReportToolContinuation",
    "toolCalls",
  ]);
  const prior = globalThis.__lcodeAgyToolContinuation;
  const reports = [];
  globalThis.__lcodeAgyToolContinuation = (report) => reports.push(report);
  try {
    const proc = {
      sessionScope: "a".repeat(64) + "\n",
      lcodeLeaseModel: "provider/model",
      dead: false,
    };
    const turn = { finalized: false, cancelRequested: false };
    const add = (id, properties = {}, owner = proc) =>
      module.toolCalls.set(id, {
        proc: owner,
        turn,
        call: { id, lcodeClientEmitted: true, result: null, ...properties },
      });
    add("tool-one");
    add("tool-deferred", { mcpResponded: true, deferred: true });
    add("tool-result", { result: { content: [] } });
    add("tool-hidden", { lcodeClientEmitted: false });
    add("tool-other", {}, { ...proc, sessionScope: "b".repeat(64) + "\n" });
    module.lcodeReportToolContinuation(proc);
    assert.deepEqual(reports.pop(), {
      sessionScope: "a".repeat(64),
      model: "provider/model",
      toolIds: ["tool-one", "tool-deferred"],
    });
    turn.finalized = true;
    module.lcodeReportToolContinuation(proc);
    assert.deepEqual(reports.pop().toolIds, []);
    turn.finalized = false;
    proc.dead = true;
    module.lcodeReportToolContinuation(proc);
    assert.deepEqual(reports.pop().toolIds, []);
    proc.dead = false;
    turn.cancelRequested = true;
    module.lcodeReportToolContinuation(proc);
    assert.deepEqual(reports.pop().toolIds, []);
    proc.sessionScope = "caller-forged-session";
    module.lcodeReportToolContinuation(proc);
    assert.equal(reports.length, 0);
    proc.sessionScope = "a".repeat(64) + "\n";
    turn.cancelRequested = false;
    const otherProc = { ...proc, dead: false };
    add("tool-same-scope", {}, otherProc);
    proc.dead = true;
    module.lcodeReportToolContinuation(proc);
    assert.deepEqual(reports.pop().toolIds, ["tool-same-scope"]);
  } finally {
    module.toolCalls.clear();
    globalThis.__lcodeAgyToolContinuation = prior;
  }
});
