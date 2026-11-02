import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { resolveProviderExecutionPolicy } from "@lcode/shared";
import { PrivacyEngine } from "./privacy-engine.js";

const SECRET = "sk-fixture-0123456789abcdefghijklmnop";
const policy = resolveProviderExecutionPolicy().privacy;
const source = (index: number) =>
  `${index}: ${"public fixture output ".repeat(16_000)} api_key=${SECRET}`;

test("long session prefixes retain sparse decisions rather than repeated public file contents", () => {
  const engine = new PrivacyEngine(policy, "01".repeat(32));
  const projected: string[] = [];
  for (let index = 0; index < 32; index++) projected.push(engine.mask(source(index)));
  assert.ok(JSON.stringify(engine.snapshot()).length < 32_000);
  const recovered = PrivacyEngine.restore(policy, engine.snapshot());
  for (const index of [0, 15, 31]) {
    assert.equal(recovered.mask(source(index)), projected[index]);
    assert.equal(recovered.restore(projected[index]!, true), source(index));
  }
  assert.equal(recovered.distinct, 1);
});

test("legacy full projections migrate losslessly without exhausting the next request", () => {
  const engine = new PrivacyEngine(policy, "02".repeat(32));
  const token = engine.mask(SECRET);
  const state = engine.snapshot();
  state.sent = Array.from({ length: 16 }, (_, index) => [
    createHmac("sha256", Buffer.from(state.seed, "hex")).update(source(index)).digest("hex"),
    source(index).replace(SECRET, token),
  ]);
  const recovered = PrivacyEngine.restore(policy, state);
  assert.ok(JSON.stringify(recovered.snapshot()).length < 1_000_000);
  for (let index = 0; index < 32; index++) {
    const masked = recovered.mask(source(index));
    assert.equal(recovered.restore(masked, true), source(index));
  }
  assert.ok(JSON.stringify(recovered.snapshot()).length < 32_000);
});

test("strict restore checks model placeholders before restoring legitimate literal prefixes", () => {
  const literal = "fixture-{{LCODE_LITERAL_PREFIX";
  const engine = new PrivacyEngine(
    resolveProviderExecutionPolicy({ privacy: { words: [literal] } }).privacy,
  );
  const token = engine.mask(literal);
  assert.equal(engine.restore(token, true), literal);
  assert.throws(() => engine.restore("{{LCODE_KEY_" + "a".repeat(32) + "}}", true));
  assert.throws(() => engine.restore("{{LCODE_INCOMPLETE", true));
});

test("sparse recovery rejects foreign tokens, malformed ranges and compressed corruption", () => {
  const engine = new PrivacyEngine(policy, "03".repeat(32));
  const token = engine.mask(SECRET);
  for (const prefix of [
    { edits: [[0, 1, "{{LCODE_KEY_" + "f".repeat(32) + "}}"]] },
    { edits: [[1, 0, token]] },
    {
      edits: [
        [0, 2, token],
        [1, 3, token],
      ],
    },
    { codec: "deflate-v1", data: "not-a-deflate-stream" },
    { edits: [], extra: true },
  ]) {
    const state = engine.snapshot();
    state.sent = [["a".repeat(64), prefix as never]];
    assert.throws(() => PrivacyEngine.restore(policy, state));
  }
});
