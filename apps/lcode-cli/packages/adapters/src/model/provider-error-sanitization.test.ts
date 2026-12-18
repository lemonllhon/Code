import assert from "node:assert/strict";
import test from "node:test";
import { stripHtmlAndSanitizeCredentials } from "./provider-error-sanitization.js";
import { summarizeProviderBusinessBody } from "./provider-business-body-summary.js";
import { summarizeProviderBody } from "./runner-diagnostic-summary.js";
import { ApiKeyPool } from "./api-key-pool-owner.js";

test("X03 stripHtmlAndSanitizeCredentials removes HTML tags/scripts and redacts tokens/keys/JWTs", () => {
  const dirty =
    '<html><head><script>alert("xss")</script><style>body{color:red}</style></head>' +
    "<body><h1>502 Bad Gateway</h1><p>Authorization: Bearer secret_tok_999 " +
    "AIzaSyD1234567890abcdefghijk ghp_1234567890abcdef123456 " +
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123456 " +
    "https://user:pass@proxy.local/v1?api_key=my_secret_key</p></body></html>";

  const clean = stripHtmlAndSanitizeCredentials(dirty)!;
  assert.ok(clean.includes("502 Bad Gateway"));
  assert.ok(!clean.includes("<script"));
  assert.ok(!clean.includes("alert("));
  assert.ok(!clean.includes("<h1>"));
  assert.ok(!clean.includes("secret_tok_999"));
  assert.ok(!clean.includes("AIzaSyD1234567890"));
  assert.ok(!clean.includes("ghp_1234567890"));
  assert.ok(!clean.includes("signature123456"));
  assert.ok(!clean.includes("user:pass@"));
  assert.ok(!clean.includes("my_secret_key"));

  const biz = summarizeProviderBusinessBody({ message: dirty, code: 502 });
  assert.ok(!String(biz.message).includes("secret_tok_999"));
  const diag = summarizeProviderBody(dirty);
  assert.ok(!String(diag?.preview).includes("AIzaSyD1234567890"));
});

test("X03 ApiKeyPool isolates x-lcode-rate-limit-scope: model without blocking other models on same key", async () => {
  const pool = new ApiKeyPool([{ id: "k1", apiKey: "sk-test-key", enabled: true }]);
  try {
    const leaseA = await pool.acquire(undefined, undefined, {
      attemptId: "a1",
      scopeKey: "s1",
      modelKey: "gemini-2.5-pro",
    });
    leaseA.observe(
      429,
      new Headers({
        "x-lcode-rate-limit-scope": "model",
        "retry-after": "60",
      }),
    );
    leaseA.release();

    // 同供应商的另一个模型不应被单模型 429 连坐，必须立即拿到 lease
    const startedAt = Date.now();
    const leaseB = await pool.acquire(undefined, undefined, {
      attemptId: "a2",
      scopeKey: "s1",
      modelKey: "gemini-2.5-flash",
    });
    assert.ok(Date.now() - startedAt < 200, "other model must not wait on model-scoped cooldown");
    assert.equal(leaseB.key.id, "k1");
    leaseB.release();

    // 而被限流的同模型 reserve 必须明确感知冷却
    assert.throws(
      () => pool.reserve({ attemptId: "a3", scopeKey: "s1", modelKey: "gemini-2.5-pro" }),
      /cooling/i,
    );
  } finally {
    pool.dispose();
  }
});
