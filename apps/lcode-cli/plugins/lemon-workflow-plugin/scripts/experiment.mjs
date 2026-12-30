import { open } from "node:fs/promises";

const maxBytes = 1024 * 1024;
const minPairs = 5;
const maxPairs = 50;
const maxSamples = 2 * maxPairs;
const maxLabel = 160;

class InputError extends Error {}
const label = (value) =>
  typeof value === "string" && value.length <= maxLabel && value.trim().length > 0;
const positiveTime = (value) =>
  Number.isFinite(value) && value >= 0.000001 && value <= Number.MAX_SAFE_INTEGER;
const count = (value) => Number.isSafeInteger(value) && value >= 0;

export function planExperiment(input) {
  if (!label(input?.workload) || !label(input.environment) || !label(input.hypothesis)) {
    throw new InputError("Supply workload, environment and hypothesis labels.");
  }
  if (!count(input.expectedUnits) || !input.expectedUnits || !positiveTime(input.maxMeasuredMs)) {
    throw new InputError("Supply a positive expectedUnits count and maxMeasuredMs budget.");
  }
  if (!count(input.pairs) || input.pairs < minPairs || input.pairs > maxPairs) {
    throw new InputError("Select 5 to 50 measurement pairs.");
  }
  return {
    order: Array.from({ length: input.pairs }, (_, i) => (i % 2 ? "BA" : "AB")),
    expectedUnits: input.expectedUnits,
    maxMeasuredMs: input.maxMeasuredMs,
  };
}

function summarize(values) {
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  const medianMs =
    ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
  return { minMs: ordered[0], maxMs: ordered.at(-1), medianMs };
}

export function compareExperiment(input) {
  const plan = planExperiment(input);
  const samples = input.samples;
  if (!Array.isArray(samples) || samples.length > maxSamples) {
    throw new InputError("Supply samples in recorded order, up to 100 observations.");
  }
  const order = plan.order.join("");
  const issues = [];
  const seen = new Map();
  let measuredMs = 0;
  if (samples.length !== order.length) issues.push({ reason: "sample-count" });
  for (const [index, sample] of samples.entries()) {
    if (
      !label(sample?.id) ||
      !label(sample.environment) ||
      !label(sample.workload) ||
      !["A", "B"].includes(sample.variant) ||
      !count(sample.completed) ||
      !count(sample.errors) ||
      typeof sample.accepted !== "boolean" ||
      !positiveTime(sample.elapsedMs)
    ) {
      throw new InputError("Invalid or incomplete sample at index " + index);
    }
    const id = sample.id.trim();
    if (seen.has(id)) issues.push({ index: seen.get(id), duplicateAt: index, reason: "duplicate" });
    else seen.set(id, index);
    if (sample.variant !== order[index]) issues.push({ index, reason: "order" });
    if (sample.workload !== input.workload) issues.push({ index, reason: "workload" });
    if (sample.environment !== input.environment) issues.push({ index, reason: "environment" });
    if (sample.completed !== plan.expectedUnits) issues.push({ index, reason: "work" });
    if (sample.errors !== 0) issues.push({ index, reason: "errors" });
    if (!sample.accepted) issues.push({ index, reason: "acceptance" });
    measuredMs += sample.elapsedMs;
  }
  if (measuredMs > plan.maxMeasuredMs) issues.push({ reason: "time-budget" });
  const facts = {
    measuredMs,
    sampleCount: samples.length,
    failedAcceptanceCount: samples.filter((sample) => !sample.accepted).length,
    errorCount: samples.reduce((total, sample) => total + sample.errors, 0),
    expectedUnits: plan.expectedUnits,
    issues,
  };
  if (issues.length) return { ...facts, status: "blocked", changePct: null };

  const pairs = plan.order.map((sequence, index) => {
    const first = index * 2;
    const baselineMs = samples[first + sequence.indexOf("A")].elapsedMs;
    const candidateMs = samples[first + sequence.indexOf("B")].elapsedMs;
    return { sequence, baselineMs, candidateMs, deltaMs: candidateMs - baselineMs };
  });
  const baseline = summarize(pairs.map((p) => p.baselineMs));
  const candidate = summarize(pairs.map((p) => p.candidateMs));
  // 同一实验不删除离群点。两组观测范围相接时，单看中位数不能排除测量波动。
  const status =
    candidate.maxMs < baseline.minMs
      ? "faster"
      : candidate.minMs > baseline.maxMs
        ? "slower"
        : "inconclusive";
  const changePct =
    status === "inconclusive"
      ? null
      : ((candidate.medianMs - baseline.medianMs) * 100) / baseline.medianMs;
  return { ...facts, status, changePct, baseline, candidate, pairs, exploratory: true };
}

async function readInput(path) {
  const handle = await open(path, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxBytes)
      throw new InputError("Input must be a regular file up to 1 MiB.");
    const bytes = Buffer.alloc(maxBytes + 1);
    let length = 0;
    while (length < bytes.length) {
      const result = await handle.read(bytes, length, bytes.length - length, length);
      if (!result.bytesRead) break;
      length += result.bytesRead;
    }
    if (length > maxBytes) throw new InputError("Input exceeds 1 MiB.");
    return JSON.parse(bytes.toString("utf8", 0, length));
  } finally {
    await handle.close();
  }
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    const planning = args[0] === "--plan";
    if (planning) args.shift();
    if (args.length !== 1 || !args[0])
      throw new InputError("Usage: experiment.mjs [--plan] input.json");
    const data = await readInput(args[0]);
    const result = planning ? planExperiment(data) : compareExperiment(data);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (error) {
    process.stderr.write(
      (error instanceof InputError ? error.message : "Cannot read the experiment JSON.") + "\n",
    );
    process.exitCode = 1;
  }
}
