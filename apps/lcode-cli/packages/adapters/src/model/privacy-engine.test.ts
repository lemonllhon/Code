import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { PrivacyEngine, PrivacyTextRestorer } from "./privacy-engine.js";
import { resolveProviderExecutionPolicy } from "@lcode/shared";

const secret = "sk-fixture-0123456789abcdefghijklmnop";
test("known input placeholders remain atomic and idempotent beside newly discovered private values", () => {
  const engine = new PrivacyEngine(resolveProviderExecutionPolicy().privacy, "01".repeat(32));
  const masked = engine.mask(`api_key=${secret}`);
  assert.equal(engine.mask(masked), masked);
  assert.equal(engine.mask(masked), masked);
  assert.equal(engine.distinct, 1);
  const next = engine.mask(`${masked} password=another-fixture-password`);
  assert.ok(next.startsWith(masked));
  assert.ok(!next.includes("another-fixture-password"));
  assert.equal(engine.restore(next), `api_key=${secret} password=another-fixture-password`);
});

test("known placeholders survive overlapping redact rules while block rules still stop input", () => {
  const engine = new PrivacyEngine(
    resolveProviderExecutionPolicy({
      privacy: {
        rules: [{ id: "whole", pattern: "before.{1,128}after", action: "mask" }],
      },
    }).privacy,
  );
  const token = engine.mask(secret);
  const source = `before ${token} after`;
  const masked = engine.mask(source);
  assert.ok(masked.includes(token));
  assert.equal(engine.restore(masked), `before ${secret} after`);
  const blocked = new PrivacyEngine(
    resolveProviderExecutionPolicy({
      privacy: { rules: [{ id: "block", pattern: "api_key=", action: "block" }] },
    }).privacy,
  );
  const known = blocked.mask(secret);
  assert.throws(() => blocked.mask(`api_key=${known}`), /Privacy rule blocked/u);
});

test("legacy cached projections that destroyed known token occurrences are replaced without cache growth", () => {
  const engine = new PrivacyEngine(resolveProviderExecutionPolicy().privacy, "01".repeat(32));
  const masked = engine.mask(`api_key=${secret}`);
  const token = masked.slice("api_key=".length);
  const state = engine.snapshot();
  const bad = "{{LCODE_CREDENTIAL_" + "ab".repeat(16) + "}}";
  state.values.push([bad, token.slice(0, -2)]);
  state.sent.push([
    createHmac("sha256", Buffer.from(state.seed, "hex")).update(masked).digest("hex"),
    `api_key=${bad}}}`,
  ]);
  const recovered = PrivacyEngine.restore(engine.policy, state);
  assert.equal(recovered.mask(masked), masked);
  const stable = recovered.snapshot();
  for (let i = 0; i < 100; i++) assert.equal(recovered.mask(masked), masked);
  assert.deepEqual(recovered.snapshot(), stable);
});

test("reasoning preview does not register values, cache prefixes or mutate observation counters", () => {
  const engine = new PrivacyEngine(resolveProviderExecutionPolicy().privacy);
  const before = engine.snapshot();
  assert.notEqual(engine.preview(secret), secret);
  assert.deepEqual(engine.snapshot(), before);
  assert.equal(engine.hits, 0);
  assert.equal(engine.ownsPlaceholders("{{LCODE_KEY_" + "a".repeat(32) + "}}"), false);
  const token = engine.mask(secret);
  assert.equal(engine.ownsPlaceholders(token), true);
  assert.equal(engine.preview(token), token);
});
test("stable isolated placeholders preserve sent prefixes and restore known values", () => {
  const engine = new PrivacyEngine(resolveProviderExecutionPolicy().privacy, "01".repeat(32));
  const masked = engine.mask(`api_key=${secret}`);
  assert.ok(!masked.includes(secret));
  assert.equal(engine.mask(`api_key=${secret}`), masked);
  assert.equal(engine.restore(masked), `api_key=${secret}`);
  const other = new PrivacyEngine(resolveProviderExecutionPolicy().privacy, "02".repeat(32));
  assert.notEqual(other.mask(`api_key=${secret}`), masked);
  assert.throws(() => other.restore(masked, true), /Unknown privacy placeholder/u);
  assert.deepEqual(
    engine.snapshot(),
    PrivacyEngine.restore(engine.policy, engine.snapshot()).snapshot(),
  );
});
test("all stream split positions and JSON escaping restore exactly", () => {
  const engine = new PrivacyEngine(
    resolveProviderExecutionPolicy({ privacy: { words: ['fixture"\\value'] } }).privacy,
    "03".repeat(32),
  );
  const masked = engine.mask('fixture"\\value');
  for (let split = 0; split <= masked.length; split++) {
    const stream = new PrivacyTextRestorer(engine);
    assert.equal(
      stream.push(masked.slice(0, split)) + stream.push(masked.slice(split)) + stream.finish(),
      'fixture"\\value',
    );
  }
  assert.equal(JSON.parse('"' + engine.restore(masked, false, true) + '"'), 'fixture"\\value');
});
test("allowlist, personal categories, words and blocking rules have explicit semantics", () => {
  const engine = new PrivacyEngine(
    resolveProviderExecutionPolicy({
      privacy: {
        emails: true,
        words: ["Fixture"],
        wordsAnyCase: true,
        allow: ["allowed@example.invalid"],
        rules: [{ id: "blocked", pattern: "blocked-[0-9]{4}", action: "block" }],
      },
    }).privacy,
  );
  assert.equal(engine.mask("allowed@example.invalid fixtures"), "allowed@example.invalid fixtures");
  assert.notEqual(
    engine.mask("FIXTURE private@example.invalid"),
    "FIXTURE private@example.invalid",
  );
  assert.throws(() => engine.mask("blocked-1234"), /Privacy rule blocked/u);
});
