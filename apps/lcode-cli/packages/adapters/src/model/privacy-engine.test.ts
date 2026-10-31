import assert from "node:assert/strict";
import test from "node:test";
import { PrivacyEngine, PrivacyTextRestorer } from "./privacy-engine.js";
import { resolveProviderExecutionPolicy } from "@lcode/shared";

const secret = "sk-fixture-0123456789abcdefghijklmnop";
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
