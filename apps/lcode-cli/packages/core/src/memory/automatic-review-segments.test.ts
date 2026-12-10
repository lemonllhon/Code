import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { MemoryLearningLease, ProjectMemoryPort } from "@lcode/contracts";
import { runAutomaticMemoryReview } from "./automatic-review.js";
import { reviewHarness, REVIEW_CURRENT_SESSION } from "./testing/review-test-fixtures.js";

test("segmented automatic learning resumes after failure and never pays for consumed segments again", async () => {
  const h = reviewHarness({ allowDerivedSignals: true });
  h.context.reviewMode = "incremental";
  h.context.turnId = "turn_fixture" as import("@lcode/contracts").TurnId;
  h.context.reviewBoundary = {
    sessionId: REVIEW_CURRENT_SESSION,
    startMessageId: "user",
    messageId: "end",
  };
  const session = await h.context.sessionStore!.getSession(h.context.sessionId);
  const consumed = new Set<string>();
  const claims = new Map<string, MemoryLearningLease>();
  h.context.fileSystemPort!.projectMemory = {
    inspectCapacity: async () => ({ available: true }),
    learning: {
      claim: async (input) => {
        if (consumed.has(input.evidenceKey)) return { status: "consumed" };
        const lease = { ...input, token: randomUUID(), expiresAt: Date.now() + 180_000 };
        claims.set(input.evidenceKey, lease);
        return { status: "claimed", lease };
      },
      finish: async ({ lease }) => {
        consumed.add(lease.evidenceKey);
        claims.delete(lease.evidenceKey);
      },
      release: async ({ lease }) => {
        claims.delete(lease.evidenceKey);
      },
    },
  } as ProjectMemoryPort;
  h.context.sessionStore!.readMemoryReviewEvidence = async (input) => {
    const page = input.cursor ? Number(input.cursor.partId) : 0;
    return {
      session,
      status: "ready",
      startMessageID: "user",
      throughMessageID: "end",
      selection: "a".repeat(64),
      content: `User: durable fixture-${page}. Assistant: completed fixture-${page}.`,
      projectedRows: 1,
      ...(page < 2
        ? {
            nextCursor: {
              messageId: "message",
              partId: String(page + 1),
              offset: 0,
              selection: "a".repeat(64),
            },
          }
        : {}),
    };
  };
  let requests = 0;
  let fail = true;
  h.state.reply = () => {
    if (++requests === 2 && fail) throw new Error("fixture failure");
    return { text: JSON.stringify({ summary: "Nothing new", items: [] }) };
  };
  await assert.rejects(
    runAutomaticMemoryReview({ query: "Review fixture facts", context: h.context }),
    { code: "model_failed" },
  );
  assert.equal(consumed.size, 1);
  assert.equal(claims.size, 0);
  fail = false;
  const result = await runAutomaticMemoryReview({
    query: "Review fixture facts",
    context: h.context,
  });
  assert.equal(result.status, "no-change");
  assert.ok(
    h.requests.some((request) =>
      JSON.stringify(request.messages).includes("Adjacent preceding original text"),
    ),
    "later pages retain separately labelled original context",
  );
  assert.equal(consumed.size, 3);
  assert.equal(requests, 4);
  await runAutomaticMemoryReview({ query: "Review fixture facts", context: h.context });
  assert.equal(requests, 4);
});

test("missing evidence after admission cannot become no-change or consume a lease", async () => {
  const h = reviewHarness();
  h.context.reviewMode = "incremental";
  h.context.reviewBoundary = { sessionId: REVIEW_CURRENT_SESSION, messageId: "missing" };
  h.context.fileSystemPort!.projectMemory = {
    inspectCapacity: async () => ({ available: true }),
  } as ProjectMemoryPort;
  await assert.rejects(
    runAutomaticMemoryReview({ query: "Review fixture facts", context: h.context }),
    { code: "source_unavailable" },
  );
  assert.equal(h.requests.length, 0);
});

test("request deadline and explicit cancellation have distinct stable codes without raw reasons", async () => {
  for (const [name, code] of [
    ["TimeoutError", "request_timeout"],
    ["AbortError", "cancelled"],
  ] as const) {
    const h = reviewHarness();
    h.context.abortSignal = AbortSignal.abort(new DOMException("PRIVATE_REASON", name));
    h.context.fileSystemPort!.projectMemory = {
      inspectCapacity: async () => ({ available: true }),
    } as ProjectMemoryPort;
    await assert.rejects(
      runAutomaticMemoryReview({ query: "Review fixture facts", context: h.context }),
      (error: unknown) => {
        assert.equal((error as { code: string }).code, code);
        assert.ok(!String(error).includes("PRIVATE_REASON"));
        return true;
      },
    );
  }
});

test("generation and verification each receive independent per-request AbortSignals", async () => {
  const h = reviewHarness({ allowDerivedSignals: true });
  h.context.reviewMode = "incremental";
  h.context.turnId = "turn_independent_signals" as import("@lcode/contracts").TurnId;
  h.context.reviewBoundary = {
    sessionId: REVIEW_CURRENT_SESSION,
    startMessageId: "user",
    messageId: "end",
  };
  const session = await h.context.sessionStore!.getSession(h.context.sessionId);
  h.context.fileSystemPort!.projectMemory = {
    inspectCapacity: async () => ({ available: true }),
    readFile: async () => null,
    listFiles: async () => [],
    saveReview: async ({ draft, verification }) => ({
      id: "prop-1",
      revision: 1,
      draft,
      verification,
      appliedItems: {},
    }),
    applyReview: async () => {},
  } as unknown as ProjectMemoryPort;
  h.context.sessionStore!.readMemoryReviewEvidence = async () => ({
    session,
    status: "ready",
    startMessageID: "user",
    throughMessageID: "end",
    selection: "b".repeat(64),
    content: "User: Always run pnpm test before merge. Assistant: Noted.",
    projectedRows: 1,
  });

  const seenSignals: AbortSignal[] = [];
  let callIndex = 0;
  h.state.reply = (request) => {
    seenSignals.push(request.abortSignal!);
    callIndex += 1;
    if (callIndex === 1) {
      const payload = JSON.parse(String(request.messages[1]!.content)) as {
        sources: Array<{ id: string }>;
      };
      return {
        text: JSON.stringify({
          summary: "Found workflow convention",
          items: [
            {
              fileName: "workflow.md",
              content: "Always run pnpm test before merge.",
              reason: "Explicit user project workflow rule",
              sourceIds: [payload.sources[0]!.id],
            },
          ],
        }),
      };
    }
    const payload = JSON.parse(String(request.messages[1]!.content)) as {
      items: Array<{ itemId: string }>;
    };
    return {
      text: JSON.stringify({
        decisions: payload.items.map((item) => ({
          itemId: item.itemId,
          accept: false,
          reason: "test rejection",
        })),
      }),
    };
  };

  const result = await runAutomaticMemoryReview({
    query: "Review fixture facts",
    context: h.context,
  });
  assert.equal(result.status, "no-change");
  assert.equal(seenSignals.length, 2);
  assert.notEqual(
    seenSignals[0],
    seenSignals[1],
    "generation 与 verification 必须持有独立 AbortSignal，避免首阶段耗尽次阶段超时预算",
  );
  assert.equal(seenSignals[0]!.aborted, false);
  assert.equal(seenSignals[1]!.aborted, false);
});
