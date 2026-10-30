import assert from "node:assert/strict";
import test from "node:test";
import {
  collectRuntimeMemorySample,
  installRuntimeMemoryTelemetry,
  parseRuntimeMemorySample,
  recordRuntimeMemoryCost,
  RUNTIME_MEMORY_SAMPLE_PREFIX,
} from "./runtimeMemoryTelemetry.js";

test("memory samples contain bounded numbers and cost peaks without source material", () => {
  recordRuntimeMemoryCost("read", 1024);
  recordRuntimeMemoryCost("search", 2048);
  const lines: string[] = [];
  const stop = installRuntimeMemoryTelemetry((line) => lines.push(line));
  stop();
  assert.equal(lines.length, 1);
  const sample = parseRuntimeMemorySample(lines[0]!)!;
  assert.equal(sample.pid, process.pid);
  assert.ok(sample.heapLimitBytes > sample.heapUsedBytes);
  assert.equal(sample.sources.readPeakChars, 1024);
  assert.equal(sample.sources.searchPeakBytes, 2048);
  sample.sources.readPeakChars = 0;
  assert.equal(collectRuntimeMemorySample().sources.readPeakChars, 1024);
  assert.doesNotMatch(lines[0]!, /NODE_OPTIONS|workspace|credential|apiKey|content/);
});

test("damaged or oversized diagnostic frames cannot affect the process", () => {
  for (const line of [
    "",
    RUNTIME_MEMORY_SAMPLE_PREFIX + "null",
    RUNTIME_MEMORY_SAMPLE_PREFIX + "{",
    RUNTIME_MEMORY_SAMPLE_PREFIX + "x".repeat(4096),
    RUNTIME_MEMORY_SAMPLE_PREFIX +
      JSON.stringify({ ...collectRuntimeMemorySample(), rssBytes: -1 }),
  ]) {
    assert.equal(parseRuntimeMemorySample(line), undefined);
  }
  const injected = parseRuntimeMemorySample(
    RUNTIME_MEMORY_SAMPLE_PREFIX +
      JSON.stringify({ ...collectRuntimeMemorySample(), secret: "not-to-be-projected" }),
  )!;
  assert.equal("secret" in injected, false);
});
