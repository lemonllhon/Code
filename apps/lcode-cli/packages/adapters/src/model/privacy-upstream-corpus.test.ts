import assert from "node:assert/strict";
import test from "node:test";
import { resolveProviderExecutionPolicy } from "@lcode/shared";
import { PrivacyEngine } from "./privacy-engine.js";

const policy = resolveProviderExecutionPolicy({
  privacy: { secrets: true, emails: true, phones: true },
}).privacy;
const cases = [
  ['{"api_key":"sk-fixture-0123456789abcdefghijklmnop"}', "sk-fixture-0123456789abcdefghijklmnop"],
  ["中文说明 TOKEN='fixture-secret-token-value'，随后继续", "fixture-secret-token-value"],
  ["postgres://fixture:fixture-password-value@db.example.test/app", "fixture-password-value"],
  ["Contact fixture+review@example.test for this synthetic task", "fixture+review@example.test"],
  ["电话样例 +86 13800000000，不是真实用户数据", "13800000000"],
  [
    "-----BEGIN PRIVATE KEY-----\nSYNTHETIC-KEY-MATERIAL\n-----END PRIVATE KEY-----",
    "SYNTHETIC-KEY-MATERIAL",
  ],
] as const;

for (const [input, secret] of cases)
  test(`synthetic privacy corpus round-trips kind ${cases.findIndex((entry) => entry[0] === input) + 1} through cold recovery`, () => {
    const engine = new PrivacyEngine(policy, "01".repeat(32));
    const masked = engine.mask(input);
    assert.ok(!masked.includes(secret));
    assert.equal(engine.mask(masked), masked);
    const recovered = PrivacyEngine.restore(policy, engine.snapshot());
    assert.equal(recovered.restore(masked), input);
    const isolated = new PrivacyEngine(policy, "02".repeat(32));
    assert.notEqual(isolated.mask(input), masked);
    assert.equal(isolated.restore(masked), masked);
  });
