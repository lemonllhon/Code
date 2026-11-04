import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const base = "../apps/lcode-cli/packages/lemon-workflow-plugin/scripts/";
const { compareSemanticRuns, observeCosts } = await import(base + "insight-evaluation.mjs");
const { collectEvidence } = await import(base + "insight-evidence.mjs");

const outcome = (quality = 1, amount = 1) => ({
  passed: true,
  quality,
  latencyMs: 100,
  cost: { amount, currency: "USD" },
});
test("paired semantic evaluation rejects a cheaper quality regression and invalid observations", () => {
  const task = { taskId: "中文代码修复", baseline: outcome(), candidate: outcome(0.5, 0.1) };
  assert.equal(compareSemanticRuns({ tasks: [task] }).qualityGatePassed, false);
  assert.deepEqual(compareSemanticRuns({ tasks: [task] }).regressions, [
    { taskId: "中文代码修复", reasons: ["quality"] },
  ]);
  assert.equal(
    compareSemanticRuns({ tasks: [{ ...task, candidate: outcome(1, 0.1) }] }).qualityGatePassed,
    true,
  );
  assert.throws(() => compareSemanticRuns({ tasks: [task, task] }), /duplicate/i);
  assert.throws(
    () => compareSemanticRuns({ tasks: [{ ...task, candidate: outcome(NaN) }] }),
    /quality/,
  );
});

test("cost observations count physical attempts, preserve unknowns and separate currencies/local days", () => {
  const prices = [
    {
      providerId: "fixture",
      modelId: "m",
      currency: "USD",
      input: 1,
      output: 2,
      cacheWrite: 3,
      cacheRead: 0.5,
    },
  ];
  const record = {
    id: "one",
    providerId: "fixture",
    modelId: "m",
    status: "completed",
    startedAt: Date.parse("2026-11-01T05:30:00Z"),
    usageKnown: true,
    inputTokens: 100,
    outputTokens: 50,
    cacheCreationInputTokens: 10,
    cacheReadInputTokens: 20,
    reasoningTokens: 40,
  };
  const report = observeCosts({
    timezone: "America/New_York",
    prices,
    attempts: [
      record,
      { ...record, id: "two", status: "error" },
      { ...record, id: "three", status: "cancelled", usageKnown: false },
      { ...record, id: "four", status: "running" },
      { ...record, id: "five", modelId: "unpriced" },
    ],
  });
  assert.equal(report.currencies.USD, 0.00042);
  assert.equal(report.unknownAttempts, 2);
  assert.equal(report.inFlightAttempts, 1);
  assert.equal(report.days["2026-11-01"].USD, 0.00042);
  assert.equal(report.months["2026-11"].USD, 0.00042);
  assert.throws(
    () => observeCosts({ timezone: "UTC", prices, attempts: [{ ...record, inputTokens: 29 }] }),
    /cache|input/i,
  );
  assert.throws(
    () => observeCosts({ timezone: "UTC", prices, attempts: [record, record] }),
    /duplicate/i,
  );
  const missing = observeCosts({
    timezone: "UTC",
    prices,
    attempts: [{ ...record, outputTokens: undefined }],
  });
  assert.equal(missing.unknownAttempts, 1);
  const cny = observeCosts({
    timezone: "Asia/Shanghai",
    prices: [...prices, { ...prices[0], modelId: "cny", currency: "CNY" }],
    attempts: [record, { ...record, id: "cny", modelId: "cny" }],
  });
  assert.deepEqual(Object.keys(cny.currencies).sort(), ["CNY", "USD"]);
  const tiny = observeCosts({
    timezone: "UTC",
    prices: [{ ...prices[0], input: 1e-10, output: 0, cacheWrite: 0, cacheRead: 0 }],
    attempts: [record],
  });
  assert.ok(tiny.currencies.USD > 0);
});

test("evidence is a read-only workspace digest and changed files change the digest", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-insights-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "demo.webm"), "fixture-recording");
  const first = await collectEvidence(root, { traceId: "fixture-trace", files: ["demo.webm"] });
  assert.equal(first.files[0].path, "demo.webm");
  assert.equal(first.files[0].bytes, 17);
  await writeFile(join(root, "demo.webm"), "changed");
  const second = await collectEvidence(root, { files: ["demo.webm"] });
  assert.notEqual(first.files[0].sha256, second.files[0].sha256);
  assert.equal(await readFile(join(root, "demo.webm"), "utf8"), "changed");
  await assert.rejects(collectEvidence(root, { files: ["../outside"] }), /workspace/);
  await assert.rejects(collectEvidence(root, { files: ["demo.webm", "demo.webm"] }), /duplicate/i);
});
