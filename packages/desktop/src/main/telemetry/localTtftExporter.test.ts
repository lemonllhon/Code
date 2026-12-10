import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createLocalTtftExporter } from "./localTtftExporter.js";

test("enabled records produce one local summary without an OTLP endpoint", async () => {
  const records: unknown[][] = [];
  const now = Date.now();
  const exporter = createLocalTtftExporter({
    env: {},
    version: "fixture",
    now: () => now,
    logger: { warn() {}, info: (...args) => records.push(args) },
  });
  const batch = {
    version: 1,
    rendererInstanceId: "fixture",
    sequence: 0,
    dropped: 0,
    records: [
      {
        version: 1,
        observationId: randomUUID(),
        start: now,
        end: now + 50,
        kind: "first_output",
        outcome: "success",
        quality: "complete",
        intervals: [],
        details: [
          {
            id: "prepare:0:http_send",
            stage: "request_assembly",
            start: now + 10,
            end: now + 10,
            source: "cli",
          },
        ],
      },
    ],
  };
  try {
    exporter.enqueue(batch);
    exporter.enqueue(batch);
    assert.equal(records.length, 1);
    assert.equal((records[0]![1] as { clickToHttpSendMs: number }).clickToHttpSendMs, 10);
  } finally {
    await exporter.shutdown();
  }
  exporter.enqueue(batch);
  assert.equal(records.length, 1);
});

test("a local log failure does not escape the existing exporter", async () => {
  const now = Date.now();
  const exporter = createLocalTtftExporter({
    env: {},
    version: "fixture",
    logger: {
      warn() {},
      info() {
        throw new Error("fixture logger");
      },
    },
  });
  try {
    assert.doesNotThrow(() =>
      exporter.enqueue({
        version: 1,
        rendererInstanceId: "fixture",
        sequence: 0,
        dropped: 0,
        records: [
          {
            version: 1,
            observationId: randomUUID(),
            start: now,
            end: now,
            kind: "excluded",
            outcome: "cancelled",
            quality: "missing",
            intervals: [],
          },
        ],
      }),
    );
  } finally {
    await exporter.shutdown();
  }
});
