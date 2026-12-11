import assert from "node:assert/strict";
import test from "node:test";
import { inventoryMemoryRoot, explicitSessionText } from "./explicit-context.js";
import { createFileSystemError } from "@lcode/contracts";
import { estimateTokens } from "../context/utils.js";
import { REVIEW_REQUEST_TOKEN_RESERVE } from "./review-common.js";
import { verifyMemoryReviewDraft } from "./review-verification.js";
import { generateMemoryReviewDraft } from "./review-generation.js";
import { validateMemoryReviewSources } from "./review-validation.js";
import {
  reviewHarness,
  reviewMessage,
  oneReviewItem,
  reviewDecisionResponse,
  REVIEW_CURRENT_SESSION,
} from "./testing/review-test-fixtures.js";

function fixture() {
  const h = reviewHarness();
  const command = reviewMessage(REVIEW_CURRENT_SESSION, "/memory command-only-text", "command");
  h.transcripts.set(REVIEW_CURRENT_SESSION, [
    reviewMessage(REVIEW_CURRENT_SESSION, "Use the shared release manifest.", "fact"),
    reviewMessage(REVIEW_CURRENT_SESSION, "Review both manifests before publishing.", "second"),
    command,
    reviewMessage(REVIEW_CURRENT_SESSION, "future-only-text", "future"),
  ]);
  h.context.sessionMemoryCommandId = command.info.id;
  return h;
}

test("explicit inventory distinguishes a missing root from an interrupted recursive scan", async () => {
  const h = fixture();
  const trace = { traceId: h.context.traceId };
  const root = h.context.memoryRoot!;
  const missing = () => {
    throw createFileSystemError({ code: "not_found", message: "Missing path" });
  };
  const fs = {
    ...h.fileSystem,
    stat: async ({ path }: { path: string }) =>
      path === root ? missing() : { path, kind: "directory" as const, symlinkChecked: true },
  };
  assert.equal((await inventoryMemoryRoot(fs, root, trace, h.controller.signal)).status, "missing");
  const interrupted = {
    ...fs,
    stat: async ({ path }: { path: string }) => ({
      path,
      kind: "directory" as const,
      symlinkChecked: true,
    }),
    listDirectory: missing,
  };
  assert.equal(
    (await inventoryMemoryRoot(interrupted, root, trace, h.controller.signal)).status,
    "unavailable",
  );
});

test("explicit turn and legacy review share the retained originals after rewind", async () => {
  const h = fixture();
  const [kept, cut, command] = h.transcripts.get(REVIEW_CURRENT_SESSION)!;
  h.sessions.get(REVIEW_CURRENT_SESSION)!.revert = {
    messageID: kept!.info.id,
    targetMessageID: cut!.info.id,
    branchCutAfterMessageID: cut!.info.id,
    keptMessageIDs: [kept!.info.id],
    branchGeneration: 1,
  };
  const store = { ...h.store, messages: async () => h.transcripts.get(REVIEW_CURRENT_SESSION)! };
  const text = await explicitSessionText(store, REVIEW_CURRENT_SESSION, command!.info.id);
  assert.match(text, /shared release manifest/);
  assert.doesNotMatch(text, /both manifests|future-only-text|command-only-text/);
});

test("command review rereads only prior turns of the issuing session at the same boundary", async () => {
  const h = fixture();
  h.state.reply = (request) => oneReviewItem(request);
  const draft = await generateMemoryReviewDraft({ query: "release", context: h.context });
  await validateMemoryReviewSources({ sources: draft.sources, context: h.context });
  assert.deepEqual(h.lists, []);
  assert.deepEqual(h.snapshots, []);
  assert.deepEqual(
    h.windows.map((w) => [w.sessionID, w.throughMessageID]),
    [
      [REVIEW_CURRENT_SESSION, "command"],
      [REVIEW_CURRENT_SESSION, "command"],
    ],
  );
  const request = JSON.stringify(h.requests[0]);
  assert.match(request, /shared release manifest/);
  assert.match(request, /both manifests/);
  assert.doesNotMatch(request, /future-only-text|command-only-text|sess_review_past/);
});

test("a command alone has no facts and never calls the model", async () => {
  const h = fixture();
  h.transcripts.set(REVIEW_CURRENT_SESSION, [h.transcripts.get(REVIEW_CURRENT_SESSION)![2]!]);
  const draft = await generateMemoryReviewDraft({ query: "release", context: h.context });
  assert.equal(draft.items.length, 0);
  assert.equal(h.requests.length, 0);
});

test("an unreadable command window is reported as an evidence failure", async () => {
  const h = fixture();
  h.transcripts.delete(REVIEW_CURRENT_SESSION);
  await assert.rejects(generateMemoryReviewDraft({ query: "release", context: h.context }), {
    code: "source_unavailable",
  });
  assert.equal(h.requests.length, 0);
});

test("session command fits each phase's output to its encoded request and the context reserve", async () => {
  const h = fixture();
  const window = 6000;
  Object.assign(h.model.properties, { contextWindow: window });
  h.state.reply = oneReviewItem;
  const draft = await generateMemoryReviewDraft({ query: "release", context: h.context });
  h.state.reply = () => reviewDecisionResponse(draft);
  await verifyMemoryReviewDraft({ draft, context: h.context });
  assert.equal(h.requests.length, 2);
  for (const request of h.requests) {
    const remaining =
      window - REVIEW_REQUEST_TOKEN_RESERVE - estimateTokens(JSON.stringify(request));
    assert.ok(request.options!.maxOutputTokens! > 0);
    assert.ok(Math.abs(request.options!.maxOutputTokens! - remaining) <= 1);
    assert.ok(request.options!.maxOutputTokens! <= remaining);
  }
});

test("manual review after rewind and compaction reads retained originals at every stage", async () => {
  const h = fixture();
  const [fact, discarded, command] = h.transcripts.get(REVIEW_CURRENT_SESSION)!;
  const compact = reviewMessage(REVIEW_CURRENT_SESSION, "DERIVED_SUMMARY", "compact");
  compact.parts.push({ ...compact.parts[0]!, type: "compaction", auto: true });
  const continuation = reviewMessage(
    REVIEW_CURRENT_SESSION,
    "UNANCHORED_CONTINUATION",
    "continuation",
  );
  const reply = {
    ...continuation,
    info: { ...continuation.info, role: "assistant" },
  } as typeof continuation;
  const cut = reviewMessage(REVIEW_CURRENT_SESSION, "DISCARDED_CUT", "cut");
  h.transcripts.set(REVIEW_CURRENT_SESSION, [fact!, compact, reply, discarded!, cut, command!]);
  h.sessions.get(REVIEW_CURRENT_SESSION)!.revert = {
    messageID: reply.info.id,
    targetMessageID: discarded!.info.id,
    keptMessageIDs: [fact!.info.id, compact.info.id, reply.info.id],
    branchCutAfterMessageID: cut.info.id,
    branchGeneration: 1,
  };
  h.state.reply = oneReviewItem;
  const draft = await generateMemoryReviewDraft({ query: "release", context: h.context });
  assert.equal(draft.items.length, 1);
  h.state.reply = () => reviewDecisionResponse(draft);
  await verifyMemoryReviewDraft({ draft, context: h.context });
  await validateMemoryReviewSources({ sources: draft.sources, context: h.context });
  for (const request of h.requests) {
    assert.match(JSON.stringify(request), /shared release manifest/);
    assert.doesNotMatch(
      JSON.stringify(request),
      /Review both manifests|DISCARDED_CUT|DERIVED_SUMMARY|UNANCHORED_CONTINUATION|command-only-text/,
    );
  }
  h.sessions.get(REVIEW_CURRENT_SESSION)!.revert!.branchGeneration = 2;
  await assert.rejects(
    validateMemoryReviewSources({ sources: draft.sources, context: h.context }),
    { code: "stale_source" },
  );
});
