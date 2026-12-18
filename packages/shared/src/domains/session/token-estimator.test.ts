import assert from "node:assert/strict";
import test from "node:test";
import { estimatePromptTokens, estimatePromptTokensConservative } from "./token-estimator.js";

test("R07 token estimator folds long whitespace/separator runs instead of 3-21x overestimation", () => {
  assert.equal(estimatePromptTokens(""), 0);
  assert.equal(estimatePromptTokensConservative(""), 0);

  // 100 KB of spaces: naive chars/3 estimated ~34,134 tokens; run-capped estimate stays < 1,000!
  const spaces = " ".repeat(100_000);
  assert.ok(estimatePromptTokens(spaces) < 1_000, `got ${estimatePromptTokens(spaces)}`);
  assert.ok(
    estimatePromptTokensConservative(spaces) <= estimatePromptTokens(spaces),
    "conservative lower bound never exceeds balanced estimate",
  );

  // Indented JSON & ASCII divider lines should not explode token counts
  const divider = "=".repeat(6_400) + "\n".repeat(1_600);
  assert.ok(estimatePromptTokens(divider) < 300, `got ${estimatePromptTokens(divider)}`);

  // CJK text accounts for denser tokenization while staying bounded
  const cjk = "这是一段用于测试中文上下文估算精度的文本。".repeat(10);
  const cjkBalanced = estimatePromptTokens(cjk);
  const cjkConservative = estimatePromptTokensConservative(cjk);
  assert.ok(cjkBalanced > 100 && cjkBalanced < cjk.length);
  assert.ok(cjkConservative > 60 && cjkConservative < cjkBalanced);

  // Emoji with skin-tone modifier counts as 1 pictograph (2 tokens), not 4
  assert.equal(estimatePromptTokens("👍"), 2);
  assert.equal(estimatePromptTokens("👍🏽"), 2);
});
