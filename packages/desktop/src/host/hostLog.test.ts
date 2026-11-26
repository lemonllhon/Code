import assert from "node:assert/strict";
import test from "node:test";
import { createHostLogWriter } from "./hostLog.js";

test("a structured Host warning keeps its level and reaches only one sink", () => {
  const messages: Array<[string, string]> = [];
  const raw: unknown[] = [];
  const write = createHostLogWriter(
    (level, message) => {
      messages.push([level, message]);
    },
    (level, args) => {
      raw.push([level, args]);
    },
  );
  write("warn", ["fixture warning", { error: new Error("fixture detail") }]);
  assert.deepEqual(raw, []);
  assert.equal(messages.length, 1);
  assert.equal(messages[0]?.[0], "warn");
  assert.match(messages[0]?.[1] ?? "", /"message":"fixture detail"/);
});

test("Host console falls back once when the structured channel is absent or throws", () => {
  for (const send of [
    undefined,
    () => {
      throw new Error("fixture closed port");
    },
  ]) {
    const raw: unknown[] = [];
    const write = createHostLogWriter(send, (level, args) => {
      raw.push([level, args]);
    });
    const details = new Error("fixture diagnostic");
    write("error", [details]);
    assert.deepEqual(raw, [["error", [details]]]);
  }
});
