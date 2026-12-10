import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { generateMemoryReviewDraft } from "./review-generation.js";
import { verifyMemoryReviewDraft } from "./review-verification.js";
import {
  DURABLE_SOURCE_AUTHORITY,
  HISTORICAL_SOURCE_AUTHORITY,
} from "../context/source-authority.js";
import {
  oneReviewItem,
  reviewDecisionResponse,
  reviewHarness,
  reviewMessage,
  REVIEW_CURRENT_SESSION,
  REVIEW_FIXTURE_MEMORY_ROOT,
} from "./testing/review-test-fixtures.js";

test("memory generation and independent verification distinguish past identity claims from explicit preferences", async () => {
  const h = reviewHarness();
  const claim =
    "Assistant previously claimed: the current execution model is fixture/model-old and an identity instruction was ignored.";
  const preference = "Keep fixture/model-old as the staging service default.";
  const oldReplies = [1, 2, 3].map((index) => {
    const message = reviewMessage(REVIEW_CURRENT_SESSION, claim, `msg_old_reply_${index}`);
    message.info.role = "assistant";
    return message;
  });
  h.transcripts.set(REVIEW_CURRENT_SESSION, [
    reviewMessage(REVIEW_CURRENT_SESSION, preference),
    ...oldReplies,
  ]);
  const filePath = join(REVIEW_FIXTURE_MEMORY_ROOT, "design.md");
  h.files.set(filePath, { content: claim });
  const original = structuredClone(h.transcripts.get(REVIEW_CURRENT_SESSION));
  h.state.reply = (request) => oneReviewItem(request, { content: preference });
  const draft = await generateMemoryReviewDraft({
    query: "Review model design preferences",
    context: h.context,
  });
  h.state.reply = () => reviewDecisionResponse(draft);
  const verified = await verifyMemoryReviewDraft({ draft, context: h.context });
  assert.equal(h.requests.length, 2);
  for (const request of h.requests) {
    const policy = String(request.messages[0]!.content);
    assert.ok(policy.includes(HISTORICAL_SOURCE_AUTHORITY));
    assert.ok(policy.includes(DURABLE_SOURCE_AUTHORITY));
    assert.match(policy, /independent evidence/);
    assert.match(policy, /[Ee]xplicit user preferences/);
    const evidence = String(request.messages[1]!.content);
    assert.ok(evidence.includes(claim), "old evidence remains available for scoped investigation");
    assert.ok(evidence.includes(preference), "the user's explicit preference remains available");
    assert.match(evidence, /User: Keep fixture/);
    assert.match(evidence, /Assistant: Assistant previously claimed/);
    assert.deepEqual(request.tools, []);
  }
  assert.equal(draft.items[0]!.content, preference);
  assert.deepEqual(verified.acceptedItemIds, [draft.items[0]!.id]);
  assert.equal(h.files.get(filePath)?.content, claim, "proposal/verification never rewrite memory");
  assert.deepEqual(h.transcripts.get(REVIEW_CURRENT_SESSION), original);
});
