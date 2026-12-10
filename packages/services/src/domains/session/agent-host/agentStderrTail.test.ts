import assert from "node:assert/strict";
import test from "node:test";
import { createAgentStderrTail } from "./agentStderrTail.js";

test("long native stacks retain the bounded OOM header instead of becoming an unexplained abort", () => {
  const tail = createAgentStderrTail({
    maxLines: 20,
    maxLineChars: 100,
    redact: (line) => line.replaceAll("fixture-private", "[redacted]"),
  });
  tail.append("FATAL ERROR: Allocation failed - JavaScript heap out of memory");
  for (let index = 0; index < 40; index++) tail.append("native stack " + index);
  tail.append("fixture-private" + "x".repeat(200));
  const result = tail.snapshot();
  assert.equal(result.lineCount, 42);
  assert.equal(result.tail.length, 20);
  assert.match(result.tail[0]!, /^FATAL ERROR:.*heap out of memory/);
  assert.doesNotMatch(result.tail.join("\n"), /fixture-private/);
  assert.ok(result.tail.at(-1)!.length < 120);
});
