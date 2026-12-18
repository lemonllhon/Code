import assert from "node:assert/strict";
import test from "node:test";
import { normalizeGoogleQuotaResponse } from "./google-quota-error.js";

test("X03 normalizeGoogleQuotaResponse emits model scope for MODEL_CAPACITY_EXHAUSTED and keeps key scope for account quota exhaustion", async () => {
  const modelCapacityRes = Response.json(
    {
      error: {
        code: 429,
        message: "No capacity available for model gemini-2.5-pro",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            reason: "MODEL_CAPACITY_EXHAUSTED",
            metadata: { model: "gemini-2.5-pro" },
          },
        ],
      },
    },
    { status: 429 },
  );
  const normalizedModel = await normalizeGoogleQuotaResponse(modelCapacityRes);
  assert.equal(normalizedModel.headers.get("x-lcode-rate-limit-scope"), "model");
  assert.equal(normalizedModel.headers.get("retry-after"), "30");

  const accountExhaustedRes = Response.json(
    {
      error: {
        code: 429,
        message: "Quota exceeded",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            reason: "DAILY_QUOTA_EXCEEDED",
          },
        ],
      },
    },
    { status: 429 },
  );
  const normalizedAccount = await normalizeGoogleQuotaResponse(accountExhaustedRes);
  assert.equal(normalizedAccount.headers.get("x-lcode-rate-limit-scope"), "key");
});
