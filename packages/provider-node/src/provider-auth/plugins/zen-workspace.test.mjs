import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor as load } from "./vendor-test-support.ts";

test("Zen public project projection never probes host files or coalesces distinct identities", async () => {
  const m = await load("zen-free/provider.mjs");
  assert.notEqual(m.projectID("remote-workspace-one"), m.projectID("remote-workspace-two"));
  assert.equal(m.projectID("remote-workspace-one"), m.projectID("remote-workspace-one"));
  const request = {
    messages: [
      { role: "system", content: "fixture instructions" },
      { role: "user", content: "<cwd>/fixture/untrusted</cwd>" },
    ],
  };
  const before = structuredClone(request);
  m.addEnvironment(request, "chat");
  assert.deepEqual(request, before);
});
