import assert from "node:assert/strict";
import test from "node:test";
import { getAutoCompactThreshold, shouldAutoCompact } from "./policy.js";
import type { CompactModelMessage } from "./manual.js";
import { buildCompactPrompt } from "./prompt.js";

const longHistory: CompactModelMessage[] = Array.from({ length: 12 }, (_, i) => [
  { role: "user", content: `requirement ${i}` },
  { role: "assistant", content: "x".repeat(100_000) },
]).flat();

test("C01/C02 large-window budget triggers before hard capacity without changing it", () => {
  const config = { contextWindow: 1_000_000, maxOutputTokens: 32_000 };
  assert.equal(getAutoCompactThreshold(config), 966_000);
  const decision = shouldAutoCompact({ messages: longHistory, config });
  assert.equal(decision.shouldCompact, true);
  assert.equal(decision.contextWindow, 1_000_000);
  assert.equal(decision.capacityThreshold, 966_000);
  assert.equal(decision.threshold, 192_000);
  assert.equal(
    shouldAutoCompact({ messages: longHistory, config: { ...config, enabled: false } }).reason,
    "disabled",
  );
  assert.equal(
    shouldAutoCompact({ messages: [{ role: "user", content: "small task" }], config })
      .shouldCompact,
    false,
  );
});

test("C01 protected recent work grows the soft budget without truncating input or looping", () => {
  const messages: CompactModelMessage[] = [
    { role: "user", content: "old requirement" },
    { role: "assistant", content: "old result" },
    { role: "user", content: "active requirement" },
    { role: "assistant", content: "x".repeat(850_000) },
  ];
  const original = JSON.stringify(messages);
  const decision = shouldAutoCompact({ messages, config: { contextWindow: 1_000_000 } });
  assert.equal(decision.shouldCompact, false);
  assert.ok(decision.threshold > 192_000);
  assert.equal(JSON.stringify(messages), original);
});

test("C02 candidate working budgets remain independent of the real window", () => {
  for (const workingContextTokens of [128_000, 192_000, 256_000]) {
    const decision = shouldAutoCompact({
      messages: longHistory,
      config: { contextWindow: 1_000_000, workingContextTokens },
    });
    assert.equal(decision.threshold, workingContextTokens);
    assert.equal(decision.shouldCompact, true);
    assert.equal(decision.contextWindow, 1_000_000);
  }
});

test("C05 summary instructions preserve continuation state without re-enumerating history", () => {
  const prompt = buildCompactPrompt("Keep the user's latest correction exact.");
  assert.match(prompt, /Current task/);
  assert.match(prompt, /Constraints/);
  assert.match(prompt, /Verified/);
  assert.match(prompt, /Next actions/);
  assert.match(prompt, /Keep the user's latest correction exact/);
  assert.doesNotMatch(prompt, /List ALL user messages|full code snippets|<analysis>/);
});

test("C06 a fresh summary plus two large protected rounds does not compact again immediately", () => {
  const decision = shouldAutoCompact({
    messages: [
      { role: "user", content: "Continuation summary with exact constraints" },
      { role: "assistant", content: "x".repeat(400_000) },
      { role: "assistant", content: "y".repeat(400_000) },
    ],
    config: { contextWindow: 1_000_000 },
  });
  assert.equal(decision.shouldCompact, false);
  assert.ok(decision.threshold > 200_000);
});
