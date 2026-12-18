import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveProviderExecutionPolicy,
  type ExecutionPolicyObservation,
} from "@lcode/shared";
import { replayFixture } from "./privacy-replay.fixture.js";

function validCnId(prefix17: string): string {
  const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const t = "10X98765432";
  let s = 0;
  for (let i = 0; i < 17; i++) s += Number(prefix17[i]) * w[i]!;
  return prefix17 + t[s % 11]!;
}

test("U03 named-secret-only tool fields and CN PII are masked upstream and reported in kindCounts", async (t) => {
  const fx = await replayFixture(t);
  fx.reply.generate = async (req) => {
    const serialized = JSON.stringify(req.messages);
    const tokens = serialized.match(/\{\{LCODE_[A-Z]+_[a-f0-9]{32}\}\}/gu) ?? [];
    return {
      text: `echo ${tokens.join(" ")}`,
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 10 },
    };
  };

  const cnId = validCnId("11010519900307123");
  const namedSecret = "opaque-vendor-secret-998877";

  // 1) Named-secret-only tool input must be masked and counted in maskedValues/maskedPlaces/kindCounts.CREDENTIAL.
  const secretOnlyModel = fx.wrap("fixture-named", fx.owner, () =>
    resolveProviderExecutionPolicy({ privacy: { secrets: true } }),
  );
  const secretRes = await secretOnlyModel.generateText({
    messages: [
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "tc-1", name: "http_call", input: { api_key: namedSecret } }],
      },
      { role: "tool", content: '{"ok":true}', toolCallId: "tc-1", toolName: "http_call" },
    ],
    options: { maxOutputTokens: 64, reasoningLevel: "low" },
  });
  const firstCall = fx.calls.at(-1);
  assert.ok(firstCall);
  assert.equal(JSON.stringify(firstCall).includes(namedSecret), false);
  const secretObs = secretRes.providerMetadata?.executionPolicy as ExecutionPolicyObservation;
  assert.equal(secretObs.maskedValues, 1);
  assert.equal(secretObs.maskedPlaces, 1);
  assert.deepEqual(secretObs.kindCounts, { CREDENTIAL: 1 });
  assert.equal(secretRes.text.includes(namedSecret), true);

  // 2) Mainland China PII emits per-category kindCounts without leaking raw PII values.
  const cnModel = fx.wrap("fixture-cn", fx.owner, () =>
    resolveProviderExecutionPolicy({ privacy: { secrets: true, cnPii: true } }),
  );
  const cnRes = await cnModel.generateText({
    messages: [{ role: "user", content: `客户身份证 ${cnId} 车牌 京A·12345 固话 010-88886666` }],
    options: { maxOutputTokens: 64, reasoningLevel: "low" },
  });
  const secondCall = fx.calls.at(-1);
  assert.ok(secondCall);
  assert.equal(JSON.stringify(secondCall).includes(cnId), false);
  assert.equal(JSON.stringify(secondCall).includes("京A·12345"), false);
  const cnObs = cnRes.providerMetadata?.executionPolicy as ExecutionPolicyObservation;
  assert.deepEqual(cnObs.kindCounts, { CNID: 1, PLATE: 1, LANDLINE: 1 });
  assert.equal(JSON.stringify(cnObs).includes(cnId), false);
  assert.equal(cnRes.text.includes(cnId), true);
  assert.equal(cnRes.text.includes("京A·12345"), true);
});
