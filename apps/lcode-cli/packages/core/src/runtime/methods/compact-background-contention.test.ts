import assert from "node:assert/strict";
import test from "node:test";
import { BackgroundCompactCandidate } from "../../compact/background-candidate.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { yieldPendingBackgroundCompactOnForegroundContention } from "./compact-background.js";

function createStubRuntime(slot: BackgroundCompactCandidate<never>) {
  const logs: Array<{ message: string; context?: Record<string, unknown> }> = [];
  const runtime = {
    backgroundCompact: slot,
    logger: {
      info: (message: string, context?: Record<string, unknown>) => {
        logs.push({ message, context });
      },
    },
  } as unknown as AgentRuntimeInternal;
  return { runtime, logs };
}

test("yieldPendingBackgroundCompactOnForegroundContention cancels pending background compact on retryable 500/429 and keeps cooldown", async () => {
  const identity = { branch: 0, model: "m", entries: [] };
  const slot = new BackgroundCompactCandidate<never>();
  let aborted = false;
  const work = slot.start(
    identity,
    async (signal) =>
      new Promise<never>((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            reject(new Error("aborted"));
          },
          { once: true },
        );
      }),
    10_000,
  );
  assert.ok(work);
  const { runtime, logs } = createStubRuntime(slot);

  // Non-retryable 401 must not cancel pending background compact
  assert.equal(
    yieldPendingBackgroundCompactOnForegroundContention(runtime, {
      attempt: 1,
      durationMs: 100,
      maxAttempts: 1,
      message: "Unauthorized",
      modelId: "gpt-test",
      providerId: "p1",
      providerKind: "openai",
      reason: "auth_failed",
      requestId: "req-1",
      retryable: false,
      statusCode: 401,
      timestamp: new Date().toISOString(),
      transport: "sse",
      type: "model_request_failed",
    } as never),
    false,
  );
  assert.equal(aborted, false);
  assert.equal(slot.state, "pending");

  // Retryable 500 concurrency contention cancels immediately with cooldown preserved
  assert.equal(
    yieldPendingBackgroundCompactOnForegroundContention(runtime, {
      attempt: 1,
      durationMs: 500,
      maxAttempts: 11,
      message: "Concurrency limit exceeded for user, please retry later",
      modelId: "gpt-test",
      providerId: "p1",
      providerKind: "openai",
      reason: "server_error",
      requestId: "req-2",
      retryable: true,
      statusCode: 500,
      timestamp: new Date().toISOString(),
      transport: "sse",
      type: "model_request_failed",
    } as never),
    true,
  );
  await work;
  assert.equal(aborted, true);
  assert.equal(slot.state, "idle");
  assert.equal(slot.isCoolingDown(15_000), true);
  assert.equal(logs.length, 1);
  assert.equal(logs[0]?.context?.event, "compact.background.cancelled");
  assert.equal(logs[0]?.context?.reason, "foreground_contention");
  assert.equal(logs[0]?.context?.statusCode, 500);
});
