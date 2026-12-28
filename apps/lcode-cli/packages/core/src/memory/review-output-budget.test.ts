import assert from "node:assert/strict";
import test from "node:test";
import { generateMemoryReviewDraft } from "./review-generation.js";
import { verifyMemoryReviewDraft } from "./review-verification.js";
import { memoryReviewProfile } from "./review-profile.js";
import {
  oneReviewItem,
  reviewDecisionResponse,
  reviewHarness,
  REVIEW_CURRENT_SESSION,
} from "./testing/review-test-fixtures.js";

function incremental() {
  const h = reviewHarness();
  h.context.reviewMode = "incremental";
  h.context.reviewBoundary = {
    sessionId: REVIEW_CURRENT_SESSION,
    messageId: h.transcripts.get(REVIEW_CURRENT_SESSION)![0]!.info.id,
  };
  return h;
}

test("incremental generation and verification reserve total output for reasoning and JSON without another request", async () => {
  const h = incremental();
  // 夹具默认只支持 8192，无法区分生成与核验两档。这里单独验证两阶段各自的上限。
  h.model.optionSpecs.maxOutputTokens.max = 32_768;
  h.state.reply = (request) =>
    request.options!.maxOutputTokens! < 6000
      ? { text: "", finishReason: "length" }
      : {
          ...oneReviewItem(request),
          usage: { inputTokens: 10, outputTokens: 6000, reasoningTokens: 4500 },
        };
  const draft = await generateMemoryReviewDraft({ query: "Facts", context: h.context });
  h.state.reply = (request) =>
    request.options!.maxOutputTokens! < 3000
      ? { text: "", finishReason: "length" }
      : {
          ...reviewDecisionResponse(draft),
          usage: { inputTokens: 10, outputTokens: 3000, reasoningTokens: 2400 },
        };
  const result = await verifyMemoryReviewDraft({ draft, context: h.context });
  assert.equal(result.acceptedItemIds.length, 1);
  assert.deepEqual(
    h.requests.map((r) => r.options!.maxOutputTokens),
    [16_384, 8_192],
  );
  assert.ok(h.requests.every((r) => r.options!.reasoningLevel === "low" && r.tools?.length === 0));
  assert.equal(h.requests.length, 2);
});

test("model maximum remains authoritative and a truncated generation has a stable phase without retry", async () => {
  const h = incremental();
  h.model.optionSpecs.maxOutputTokens.max = 1024;
  h.state.reply = () => ({ text: "", finishReason: "length" });
  await assert.rejects(generateMemoryReviewDraft({ query: "Facts", context: h.context }), {
    code: "output_truncated",
    phase: "generation",
  });
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0]!.options!.maxOutputTokens, 1024);
});

test("paged automatic evidence reserves generation and verification separately within model and context limits", () => {
  const h = incremental();
  h.store.readMemoryReviewEvidence = async () => {
    throw new Error("profile must not perform IO");
  };
  assert.equal(memoryReviewProfile(h.context).generationOutputTokenLimit, 8192);
  assert.equal(memoryReviewProfile(h.context).verificationOutputTokenLimit, 8192);
  h.model.optionSpecs.maxOutputTokens.max = 32_768;
  assert.equal(memoryReviewProfile(h.context).generationOutputTokenLimit, 16_384);
  assert.equal(memoryReviewProfile(h.context).verificationOutputTokenLimit, 8_192);
  Object.assign(h.model.properties, { contextWindow: 98_304 });
  assert.equal(memoryReviewProfile(h.context).generationOutputTokenLimit, 12_288);
  assert.equal(memoryReviewProfile(h.context).verificationOutputTokenLimit, 8_192);
  Object.assign(h.model.properties, { contextWindow: 8192 });
  const small = memoryReviewProfile(h.context);
  assert.equal(small.generationOutputTokenLimit, 1024);
  assert.equal(small.verificationOutputTokenLimit, 1024);
  assert.ok(small.requestTokenLimit + small.generationOutputTokenLimit < 8192);
  h.model.optionSpecs.maxOutputTokens.max = 512;
  assert.equal(memoryReviewProfile(h.context).generationOutputTokenLimit, 512);
  assert.equal(memoryReviewProfile(h.context).verificationOutputTokenLimit, 512);
  h.context.reviewMode = undefined;
  h.model.optionSpecs.maxOutputTokens.max = 8192;
  assert.equal(memoryReviewProfile(h.context).generationOutputTokenLimit, 4096);
  assert.equal(memoryReviewProfile(h.context).verificationOutputTokenLimit, 2048);
});

test("truncated verification never accepts even a parseable partial decision and never retries", async () => {
  const h = incremental();
  h.state.reply = oneReviewItem;
  const draft = await generateMemoryReviewDraft({ query: "Facts", context: h.context });
  h.state.reply = () => ({ ...reviewDecisionResponse(draft), finishReason: "length" });
  await assert.rejects(verifyMemoryReviewDraft({ draft, context: h.context }), {
    code: "output_truncated",
    phase: "verification",
  });
  assert.equal(h.requests.length, 2);
});
