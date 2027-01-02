import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor } from "./vendor-test-support.ts";

test("catalog recovery restarts only an undispatched session, once, after stopping its process", async () => {
  const { startSelectedProc } = await loadPatchedVendor("agy-cli/index.mjs", ["startSelectedProc"]);
  const degraded = Object.assign(new Error("missing catalog"), { code: "degraded_session" });
  for (const [eligible, code, secondFails] of [
    [true, "degraded_session", false],
    [true, "degraded_session", true],
    [false, "degraded_session", false],
    [true, "forbidden", false],
  ]) {
    const events = [];
    const first = {
      start: async () => {
        events.push("start");
        throw Object.assign(new Error(), { code });
      },
      stop: async () => {
        events.push("stop");
      },
    };
    const cold = {
      start: async () => {
        events.push("cold");
        if (secondFails) throw degraded;
      },
      stop: async () => {
        events.push("stop-cold");
      },
    };
    const run = startSelectedProc(
      first,
      () => first.start(),
      () => cold,
      eligible,
    );
    if (eligible && code === "degraded_session" && !secondFails) assert.equal(await run, cold);
    else await assert.rejects(run, { code });
    assert.deepEqual(events, [
      "start",
      "stop",
      ...(eligible && code === "degraded_session"
        ? ["cold", ...(secondFails ? ["stop-cold"] : [])]
        : []),
    ]);
  }
});
