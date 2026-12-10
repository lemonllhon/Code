import assert from "node:assert/strict";
import test from "node:test";
import { normalizeProviderAccountQuota } from "./providerAccountQuotaNormalization.js";
const now = Date.parse("2026-11-23T00:00:00Z");
const month = {
  name: "Credits",
  unit: "credits",
  span: 2592000,
  used: 100,
  amount: 100,
  limit: 100,
  aside: true,
  __lcodeKiroBonusPool: true,
};
const bonus = {
  name: "Fixture bonus",
  unit: "credits",
  amount: 1,
  limit: 20,
  used: 5,
  aside: true,
  runsOutAt: new Date(now + 86400000).toISOString(),
  __lcodeKiroBonusActive: true,
};

test("Kiro's full monthly plan can consume a proven active bonus without losing its real limit", () => {
  const raw = { windows: [month, bonus] };
  const before = structuredClone(raw);
  const result = normalizeProviderAccountQuota("kiro", raw, now);
  assert.equal(result.status, "ready");
  const execution = result.windows.filter((w) => w.kind !== "informational");
  assert.equal(execution.length, 1);
  assert.equal(execution[0]!.remaining, 19);
  assert.equal(execution[0]!.expiresAt, bonus.runsOutAt);
  assert.equal(execution[0]!.kind, "expiring-balance");
  assert.deepEqual(raw, before);
});

test("expired, exhausted, partial and foreign-provider bonus claims cannot relax a monthly limit", () => {
  for (const change of [
    { __lcodeKiroBonusActive: false },
    { runsOutAt: new Date(now - 1).toISOString() },
    { amount: 20, used: 100 },
    { quality: "partial" },
    { limit: undefined },
  ]) {
    const result = normalizeProviderAccountQuota(
      "kiro",
      { windows: [month, { ...bonus, ...change }] },
      now,
    );
    assert.ok(result.windows.some((w) => w.kind !== "informational" && w.usedPercent === 100));
  }
  const foreign = normalizeProviderAccountQuota("grok", { windows: [month, bonus] }, now);
  assert.ok(foreign.windows.some((w) => w.kind !== "informational" && w.usedPercent === 100));
});

test("Kiro regional rows and unproven aside remain constraints", () => {
  const result = normalizeProviderAccountQuota(
    "kiro",
    { windows: [{ ...month, __lcodeKiroBonusPool: undefined }, bonus] },
    now,
  );
  assert.ok(result.windows.some((w) => w.kind !== "informational" && w.usedPercent === 100));
});
