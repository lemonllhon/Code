import assert from "node:assert/strict";
import test from "node:test";
import type { LocalTtftRecord } from "@lcode/shared";
import { createLocalTtftSummary } from "./localTtftSummary.js";

function record(quality: LocalTtftRecord["quality"]): LocalTtftRecord {
  return {
    version: 1,
    observationId: "fixture",
    kind: "first_output",
    outcome: "success",
    start: 100,
    end: 200,
    quality,
    intervals: [],
    details: [
      {
        id: "prepare:0:http_send",
        stage: "request_assembly",
        start: 140,
        end: 140,
        source: "cli",
        requestId: "fixture-request",
      },
    ],
  };
}
test("local summary emits click-to-send only with trustworthy clock alignment", () => {
  assert.equal(createLocalTtftSummary(record("complete")).clickToHttpSendMs, 40);
  assert.equal(createLocalTtftSummary(record("missing")).clickToHttpSendMs, undefined);
  assert.equal(
    createLocalTtftSummary({ ...record("complete"), cliTimingReliable: false }).clickToHttpSendMs,
    undefined,
  );
});
test("summary does not copy arbitrary payloads, detail IDs, provider or model", () => {
  const input = {
    ...record("complete"),
    provider: "private-provider",
    model: "private-model",
    secret: "private-value",
  };
  const serialized = JSON.stringify(createLocalTtftSummary(input));
  assert.ok(!serialized.includes("private"));
  assert.ok(!serialized.includes("prepare:0"));
});
