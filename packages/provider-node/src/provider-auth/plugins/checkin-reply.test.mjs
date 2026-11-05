import assert from "node:assert/strict";
import test from "node:test";
import { normalizePluginCheckinReply } from "./checkin-reply.mjs";

test("native campaign deadline maps to the strict shared reply without native diagnostic fields", () => {
  assert.deepEqual(
    normalizePluginCheckinReply({
      outcome: "done",
      until: "2026-10-29T10:00:00+08:00",
      credit: 0,
      message: "native detail",
      signIn: "kept",
    }),
    { outcome: "done", credit: 0, validUntil: "2026-10-29T02:00:00.000Z" },
  );
});
test("malformed deadline is not silently converted into a successful all-day cache", () => {
  assert.throws(() => normalizePluginCheckinReply({ outcome: "done", until: "invalid" }));
});

test("Qoder missing native runtime is a dependency problem without leaking its native diagnostic", () => {
  assert.deepEqual(
    normalizePluginCheckinReply(
      {
        outcome: "ineligible",
        message: "Qoder check-in: device identity runtime not found. fixture-private-path",
      },
      "qoder",
    ),
    { outcome: "failed", error: "dependency_required" },
  );
  assert.deepEqual(
    normalizePluginCheckinReply(
      { outcome: "ineligible", message: "No campaign for this device" },
      "qoder",
    ),
    { outcome: "ineligible" },
  );
});
