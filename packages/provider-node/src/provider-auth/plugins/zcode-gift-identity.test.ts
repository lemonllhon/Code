import assert from "node:assert/strict";
import test from "node:test";
import { fixture, account } from "./backport-test-support.js";

test("actual ZCode gift windows retain stable resource IDs across rename and reorder", async (t) => {
  const now = Math.floor(Date.now() / 1000);
  const balance = {
    server_time: now,
    plans: ["a", "b"].map((id) => ({
      plan_id: "start",
      user_plan_id: id,
      name: "Same plan",
      status: "active",
      ends_at: now + 86400,
    })),
    balances: ["a", "b"].map((id) => ({
      plan_id: "start",
      user_plan_id: id,
      entitlement_id: "e",
      show_name: "GLM-5.3-Flash",
      capabilities: ["model:GLM-5.3-Flash"],
      total_units: 100,
      remaining_units: id === "a" ? 80 : 40,
      expires_at: now + 3600,
    })),
  };
  const f = await fixture(t, "zai", ({ path }) =>
    path.includes("billing/balance") ? { json: { data: balance } } : { json: {} },
  );
  const a = account({
    type: "oauth",
    access: "fixture",
    refresh: JSON.stringify({ site: "zai", key: "", jwt: "fixture", device: "fixture" }),
  });
  const first = (await f.driver.quota!(a.context)) as {
    windows: { id?: string; stableId?: boolean; amount?: number }[];
  };
  const before = first.windows.filter((w) => w.amount !== undefined);
  assert.equal(before.length, 2);
  assert.ok(before.every((w) => w.id && w.stableId === true));
  assert.notEqual(before[0]!.id, before[1]!.id);
  balance.plans.forEach((p) => {
    p.name = "Renamed company grant";
  });
  balance.balances.reverse().forEach((b) => {
    b.show_name = "Renamed model label";
  });
  const after = (await f.driver.quota!(a.context)) as typeof first;
  assert.deepEqual(
    new Map(after.windows.filter((w) => w.amount !== undefined).map((w) => [w.amount, w.id])),
    new Map(before.map((w) => [w.amount, w.id])),
  );
});
