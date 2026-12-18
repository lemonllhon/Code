import assert from "node:assert/strict";
import test from "node:test";
import {
  findPrivacyMatches,
  isValidCnIdCard,
  isValidCnUscc,
  previewPrivacyText,
} from "./privacy-rules.js";
import { resolveProviderExecutionPolicy } from "./provider-execution-policy.js";

function makeValidCnId(prefix17: string): string {
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const table = "10X98765432";
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += Number(prefix17[i]) * weights[i]!;
  return prefix17 + table[sum % 11]!;
}

function makeValidUscc(prefix17: string): string {
  const alphabet = "0123456789ABCDEFGHJKLMNPQRTUWXY";
  const weights = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += alphabet.indexOf(prefix17[i]!) * weights[i]!;
  return prefix17 + alphabet[(31 - (sum % 31)) % 31]!;
}

test("U03 deterministic CN ID & USCC validators verify checksums, province codes, and leap dates", () => {
  const validId = makeValidCnId("11010520000229123"); // leap day 2000-02-29
  const validIdWithX = makeValidCnId("11010519491231002"); // check digit X
  assert.equal(isValidCnIdCard(validId), true);
  assert.equal(isValidCnIdCard(validIdWithX), true);
  assert.equal(isValidCnIdCard(validIdWithX.toLowerCase()), true);
  assert.equal(isValidCnIdCard(validId.slice(0, 17) + "9"), false); // bad checksum
  assert.equal(isValidCnIdCard(makeValidCnId("11010520250229123")), false); // 2025 non-leap year
  assert.equal(isValidCnIdCard(makeValidCnId("99010519900101123")), false); // invalid province

  const validUscc = makeValidUscc("91310000MA1FL3XQ1");
  assert.equal(isValidCnUscc(validUscc), true);
  const wrongCheck = validUscc.slice(0, 17) + (validUscc[17] === "0" ? "1" : "0");
  assert.equal(isValidCnUscc(wrongCheck), false);
  assert.equal(isValidCnUscc("91310000IO1FL3XQ10"), false); // forbidden I/O
});

test("U03 findPrivacyMatches covers all 5 Mainland China PII detectors and respects cnPii toggle", () => {
  const cnId = makeValidCnId("31010119920815003");
  const uscc = makeValidUscc("91440300MA5D12345");
  const sample = [
    `身份证 ${cnId}`,
    `信用代码 ${uscc}`,
    "普通车牌 京A·12345 新能源 沪AD12345",
    "固话 010-88886666 以及 (0755) 26001234",
    "中文邮箱 张三@example.cn",
    "非敏感 110105202502300012 京AABCD 12345678901",
  ].join("\n");

  // Off by default -> zero CN PII matches & resolved default omits cnPii to preserve legacy scope hash.
  const offPolicy = resolveProviderExecutionPolicy({});
  assert.equal("cnPii" in offPolicy.privacy, false);
  assert.deepEqual(findPrivacyMatches(sample, offPolicy.privacy), []);

  // Enabled -> matches all 5 deterministic kinds with zero false positives on invalid strings.
  const onPolicy = resolveProviderExecutionPolicy({ privacy: { cnPii: true } });
  const matches = findPrivacyMatches(sample, onPolicy.privacy);
  assert.deepEqual(
    matches.map((m) => [m.kind, m.value]),
    [
      ["CNID", cnId],
      ["USCC", uscc],
      ["PLATE", "京A·12345"],
      ["PLATE", "沪AD12345"],
      ["LANDLINE", "010-88886666"],
      ["LANDLINE", "(0755) 26001234"],
      ["EMAIL", "张三@example.cn"],
    ],
  );

  // Allow list skips exact value cleanly; preview replaces tokens cleanly.
  const allowPolicy = resolveProviderExecutionPolicy({
    privacy: { cnPii: true, allow: [cnId] },
  });
  const preview = previewPrivacyText(`id=${cnId} plate=京A·12345`, allowPolicy.privacy);
  assert.equal(preview.includes(cnId), true);
  assert.equal(preview.includes("[PLATE_1]"), true);
});
