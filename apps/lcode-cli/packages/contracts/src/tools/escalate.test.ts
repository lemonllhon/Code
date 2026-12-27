import assert from "node:assert/strict";
import test from "node:test";
import { EscalateInputSchema, EscalateInputJsonSchema } from "./escalate.js";

test("escalate exposes optional, bounded, distinct suggestions to the actor", () => {
  const old = { question: "Which format?" };
  assert.deepEqual(EscalateInputSchema.parse(old), old);
  const input = { ...old, options: ["JSON", "CSV", "X".repeat(200)] };
  assert.deepEqual(EscalateInputSchema.parse(input), input);
  assert.match(JSON.stringify(EscalateInputJsonSchema), /"options":/);
  for (const options of [
    [],
    ["A"],
    ["A", 1],
    ["A", " "],
    ["A", " A "],
    ["A", "X".repeat(201)],
    Array.from("ABCDEFG"),
  ]) {
    assert.equal(EscalateInputSchema.safeParse({ ...old, options }).success, false);
  }
});
