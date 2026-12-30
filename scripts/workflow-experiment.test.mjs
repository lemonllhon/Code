import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  compareExperiment,
  planExperiment,
} from "../apps/lcode-cli/plugins/lemon-workflow-plugin/scripts/experiment.mjs";

const plan = {
  workload: "editor-2000",
  environment: "isolated",
  hypothesis: "fewer redraws",
  expectedUnits: 20,
  pairs: 5,
  maxMeasuredMs: 5000,
};
const samples = [..."ABBAABBAAB"].map((variant, i) => ({
  id: "run-" + i,
  variant,
  workload: plan.workload,
  environment: plan.environment,
  completed: 20,
  errors: 0,
  accepted: true,
  elapsedMs: variant === "A" ? 100 : 80,
}));
const compare = (overrides = {}) => compareExperiment({ ...plan, samples, ...overrides });

test("fixed work, alternating order, disjoint ranges and medians determine an exploratory change", () => {
  assert.deepEqual(planExperiment(plan).order, ["AB", "BA", "AB", "BA", "AB"]);
  const faster = compare();
  assert.equal(faster.status, "faster");
  assert.equal(faster.changePct, -20);
  assert.equal(faster.pairs.length, 5);
  assert.equal(faster.pairs[1].baselineMs, 100);
  assert.equal(faster.pairs[1].candidateMs, 80);
  assert.equal(faster.pairs[1].deltaMs, -20);
  assert.equal(faster.candidate.medianMs, 80);
  assert.equal(faster.measuredMs, 900);
  const slower = compare({
    samples: samples.map((s) => ({ ...s, elapsedMs: s.variant === "B" ? 125 : 100 })),
  });
  assert.equal(slower.status, "slower");
  assert.equal(slower.changePct, 25);
  for (const elapsedMs of [100, 102]) {
    const noisy = compare({ samples: samples.with(1, { ...samples[1], elapsedMs }) });
    assert.equal(noisy.status, "inconclusive");
    assert.equal(noisy.changePct, null);
  }
});

test("invalid pairs preserve evidence without producing speedup claims", () => {
  for (const [field, reason] of [
    [{ completed: 19 }, "work"],
    [{ completed: 21 }, "work"],
    [{ errors: 1 }, "errors"],
    [{ accepted: false }, "acceptance"],
    [{ id: "run-1" }, "duplicate"],
    [{ variant: "B" }, "order"],
    [{ environment: "changed" }, "environment"],
    [{ workload: "different" }, "workload"],
  ]) {
    const result = compare({ samples: samples.with(0, { ...samples[0], ...field }) });
    assert.equal(result.status, "blocked", reason);
    assert.equal(result.changePct, null);
    assert.ok(result.issues.some((i) => i.reason === reason && i.index === 0));
  }
  for (const input of [
    { samples: samples.slice(1) },
    { samples: samples.concat(samples[0]) },
    { maxMeasuredMs: 899 },
  ]) {
    const result = compare(input);
    assert.equal(result.status, "blocked");
    assert.equal(result.changePct, null);
  }
  const partial = compare({
    samples: samples.with(2, { ...samples[2], errors: 3, accepted: false }),
  });
  assert.equal(partial.errorCount, 3);
  assert.equal(partial.failedAcceptanceCount, 1);
  assert.throws(() => compare({ pairs: 4 }));
  assert.throws(() => compare({ pairs: 51 }));
  assert.throws(() => compare({ expectedUnits: 0 }));
  assert.throws(() => compare({ samples: samples.with(0, { ...samples[0], elapsedMs: NaN }) }));
  assert.throws(() => compare({ samples: samples.with(0, { ...samples[0], errors: undefined }) }));
});

test("benchmark command uses the plugin input-only script in plan and compare mode", async (t) => {
  const plugin = new URL("../apps/lcode-cli/plugins/lemon-workflow-plugin/", import.meta.url);
  const command = await readFile(new URL("commands/benchmark.md", plugin), "utf8");
  assert.match(command, /scripts\/experiment\.mjs/);
  const script = fileURLToPath(new URL("scripts/experiment.mjs", plugin));
  const cwd = await mkdtemp(join(tmpdir(), "workflow-benchmark-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const path = join(cwd, "experiment.json");
  const run = (...args) => promisify(execFile)(process.execPath, [script, ...args, path], { cwd });
  await writeFile(path, JSON.stringify(plan));
  assert.deepEqual(JSON.parse((await run("--plan")).stdout).order, planExperiment(plan).order);
  const original = JSON.stringify({ ...plan, samples });
  await writeFile(path, original);
  assert.equal(JSON.parse((await run()).stdout).status, "faster");
  assert.equal(await readFile(path, "utf8"), original);
  await writeFile(path, "bad private fixture");
  await assert.rejects(run(), (e) => e.code === 1 && !e.stderr.includes("private fixture"));
  await writeFile(path, " ".repeat(1024 * 1024 + 1));
  await assert.rejects(run(), /1 MiB/);
});
