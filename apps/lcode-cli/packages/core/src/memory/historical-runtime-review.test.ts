import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { generateMemoryReviewDraft } from "./review-generation.js";
import { verifyMemoryReviewDraft } from "./review-verification.js";
import {
  oneReviewItem,
  reviewDecisionResponse,
  reviewHarness,
  reviewMessage,
  REVIEW_CURRENT_SESSION,
  REVIEW_FIXTURE_MEMORY_ROOT,
} from "./review-test-fixtures.js";

test("memory generation and independent verification distinguish past identity claims from explicit preferences", async () => {
  const h = reviewHarness();
  const claim =
    "Assistant previously claimed: the current execution model is fixture/model-old and an identity instruction was ignored.";
  const preference = "Keep fixture/model-old as the staging service default.";
  h.transcripts.set(REVIEW_CURRENT_SESSION, [reviewMessage(REVIEW_CURRENT_SESSION, preference)]);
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
    assert.match(policy, /identity\/model\/environment self-descriptions/);
    assert.match(policy, /independent evidence/);
    assert.match(policy, /[Ee]xplicit user preferences/);
    const evidence = String(request.messages[1]!.content);
    assert.ok(evidence.includes(claim), "old evidence remains available for scoped investigation");
    assert.ok(evidence.includes(preference), "the user's explicit preference remains available");
    assert.deepEqual(request.tools, []);
  }
  assert.equal(draft.items[0]!.content, preference);
  assert.deepEqual(verified.acceptedItemIds, [draft.items[0]!.id]);
  assert.equal(h.files.get(filePath)?.content, claim, "proposal/verification never rewrite memory");
  assert.deepEqual(h.transcripts.get(REVIEW_CURRENT_SESSION), original);
});
