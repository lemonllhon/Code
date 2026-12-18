import assert from "node:assert/strict";
import test from "node:test";
import { resolveProviderExecutionPolicy } from "./provider-execution-policy.js";
import { findPrivacyMatches, validatePrivacyRegexPattern } from "./privacy-rules.js";

test("X10 privacy-rules isolates a single invalid regex rule without aborting valid rules or block enforcement", () => {
  assert.equal(validatePrivacyRegexPattern("proj-[0-9]+").ok, true);
  assert.equal(validatePrivacyRegexPattern("[unclosed").ok, false);

  const basePrivacy = resolveProviderExecutionPolicy({
    privacy: { secrets: true },
  }).privacy;

  // 模拟磁盘手工篡改或历史异常配置绕过 schema 校验直接进入 findPrivacyMatches
  const matches = findPrivacyMatches("token sk-1234567890abcdef123456 and INTERNAL-9042", {
    ...basePrivacy,
    rules: [
      { id: "bad-1", pattern: "[unclosed", action: "mask" },
      { id: "good-1", pattern: "INTERNAL-[0-9]{4}", action: "mask" },
    ],
  });
  assert.ok(matches.some((m) => m.kind === "KEY" && m.value === "sk-1234567890abcdef123456"));
  assert.ok(matches.some((m) => m.kind === "RULE" && m.value === "INTERNAL-9042"));

  // 有效 block 规则仍然必须抛出门禁异常，不能被单条正则容错吞掉
  assert.throws(
    () =>
      findPrivacyMatches("leak TOP-SECRET-CODE now", {
        ...basePrivacy,
        rules: [
          { id: "bad-2", pattern: "(unclosed", action: "mask" },
          { id: "block-1", pattern: "TOP-SECRET-CODE", action: "block" },
        ],
      }),
    /Privacy rule blocked the request/,
  );
});
