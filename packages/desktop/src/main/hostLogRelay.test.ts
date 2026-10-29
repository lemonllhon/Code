import assert from "node:assert/strict";
import test from "node:test";
import { createHostLogRelay } from "./hostLogRelay.js";

function fixture() {
  const entries: { level: string; args: unknown[] }[] = [];
  const logger = {
    info: (...args: unknown[]) => entries.push({ level: "info", args }),
    warn: (...args: unknown[]) => entries.push({ level: "warn", args }),
    error: (...args: unknown[]) => entries.push({ level: "error", args }),
  };
  const relay = createHostLogRelay("fixture", logger);
  return { entries, relay };
}

test("stderr survives structured logs arriving before and after native diagnostics", () => {
  const { entries, relay } = fixture();
  relay.onStderr("early native failure\n");
  relay.onStdout("mirrored startup\n");
  relay.onStructuredLog({ level: "info", source: "host", message: "ready" });
  relay.onStderr("FATAL ERROR: allocation failed\n  1: native frame\n");
  relay.flushRawLogs();
  assert.deepEqual(
    entries.filter((entry) => entry.level === "error").map((entry) => entry.args[1]),
    ["early native failure", "FATAL ERROR: allocation failed", "  1: native frame"],
  );
  assert.equal(entries.filter((entry) => String(entry.args[0]).includes("host-stdout")).length, 0);
});

test("stderr is recorded while the Host is alive, without waiting for exit", () => {
  const { entries, relay } = fixture();
  relay.onStructuredLog({ level: "warn", source: "host", message: "starting" });
  relay.onStderr("native assertion\n");
  assert.equal(entries.at(-1)?.args[1], "native assertion");
  assert.equal(entries.at(-1)?.level, "error");
});

test("stderr classifies a warning and a fatal line sharing the same chunk independently", () => {
  const { entries, relay } = fixture();
  relay.onStderr(
    "(node:42) ExperimentalWarning: fixture warning\r\nFATAL ERROR: fixture\r\n  native stack\r\n",
  );
  relay.flushRawLogs();
  assert.deepEqual(
    entries.map((entry) => entry.level),
    ["warn", "error", "error"],
  );
  assert.deepEqual(
    entries.map((entry) => entry.args[1]),
    ["(node:42) ExperimentalWarning: fixture warning", "FATAL ERROR: fixture", "  native stack"],
  );
});

test("stderr buffers split lines and keeps a final unterminated fragment exactly once", () => {
  const { entries, relay } = fixture();
  relay.onStderr("FATAL ER");
  relay.onStderr("ROR: fixture\r");
  relay.onStderr("\n  unfinished frame");
  assert.equal(entries.length, 1);
  relay.flushRawLogs();
  relay.flushRawLogs();
  assert.deepEqual(
    entries.map((entry) => entry.args[1]),
    ["FATAL ERROR: fixture", "  unfinished frame"],
  );
});

test("stdout remains a one-time fallback when no structured log was received", () => {
  const { entries, relay } = fixture();
  relay.onStdout("startup failed\n");
  relay.onStderr("native cause\n");
  relay.flushRawLogs();
  relay.flushRawLogs();
  assert.deepEqual(
    entries.map((entry) => entry.args[1]),
    ["native cause", "startup failed\n"],
  );
});

test("structured logs retain renderer projection and severity while suppressing stdout mirrors", () => {
  const entries: unknown[][] = [];
  const projections: unknown[] = [];
  const relay = createHostLogRelay(
    "fixture",
    { info() {}, warn() {}, error: (...args) => entries.push(args) },
    (entry) => projections.push(entry),
  );
  relay.onStructuredLog({ level: "error", source: "host", message: "structured failure" });
  relay.onStdout("late stdout mirror\n");
  relay.flushRawLogs();
  assert.equal(entries.length, 1);
  assert.match(String(entries[0]?.[0]), /structured failure/u);
  assert.equal(projections.length, 1);
});

test("stdout fallback retains a bounded tail and reports dropped bytes", () => {
  const { entries, relay } = fixture();
  relay.onStdout("x".repeat(100_000));
  relay.onStdout("tail marker");
  relay.flushRawLogs();
  const fallback = entries.find((entry) => entry.level === "info");
  assert.equal(Buffer.byteLength(String(fallback?.args[1])), 65_536);
  assert.ok(String(fallback?.args[1]).endsWith("tail marker"));
  assert.deepEqual(entries.find((entry) => entry.level === "warn")?.args[1], {
    droppedBytes: 100_000 + "tail marker".length - 65_536,
  });
});

test("stderr decodes split UTF-8 bytes, including a partial character across exit and stream end", () => {
  const { entries, relay } = fixture();
  const bytes = Buffer.from("原生栈\n");
  relay.onStderr(bytes.subarray(0, 1));
  relay.flushRawLogs();
  relay.onStderr(bytes.subarray(1, 5));
  relay.onStderr(bytes.subarray(5));
  relay.flushStderr();
  relay.flushStderr();
  assert.deepEqual(
    entries.map((entry) => entry.args[1]),
    ["原生栈"],
  );
});

test("stderr segments long unterminated lines without dropping text", () => {
  const { entries, relay } = fixture();
  const text = "x".repeat(180_000) + "tail";
  relay.onStderr(text);
  assert.ok(entries.length >= 2, "long output cannot remain entirely buffered until exit");
  relay.flushStderr();
  assert.equal(entries.map((entry) => entry.args[1]).join(""), text);
  assert.ok(entries.every((entry) => String(entry.args[1]).length <= 65_536));
});

test("stderr long-line segmentation never writes half of a four-byte UTF-8 character", () => {
  const { entries, relay } = fixture();
  const text = "x".repeat(65_535) + "🦊tail";
  relay.onStderr(Buffer.from(text));
  relay.flushStderr();
  for (const entry of entries) {
    const segment = String(entry.args[1]);
    assert.ok(
      Buffer.from(segment).toString("utf8") === segment,
      "each persisted segment is valid UTF-8",
    );
  }
  assert.equal(entries.map((entry) => entry.args[1]).join(""), text);
});

test("diagnostic sink failure does not escape stream, structured or exit callbacks", () => {
  const fail = () => {
    throw new Error("fixture sink failed");
  };
  const relay = createHostLogRelay("fixture", { info: fail, warn: fail, error: fail }, fail);
  assert.doesNotThrow(() => {
    relay.onStructuredLog({ level: "info", source: "host", message: "ready" });
    relay.onStderr("fatal\n");
    relay.onStderr("tail");
    relay.flushRawLogs();
  });
});
