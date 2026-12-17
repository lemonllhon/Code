import assert from "node:assert/strict";
import test from "node:test";
import type { RuntimeCommand } from "../command-queue.js";
import { createExternalTurnFaultError, createTurnFailureError } from "../helpers/turn-errors.js";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  beginForegroundExecution,
  stopActiveForegroundExecution,
} from "./runtime-foreground-execution.js";
import { isRetryableStreamRecoveryFailure } from "./streaming-recovery.js";

test("isRetryableStreamRecoveryFailure recovers mid-stream Peer disconnected and transport drops", () => {
  assert.equal(isRetryableStreamRecoveryFailure(new Error("Peer disconnected")), true);
  assert.equal(isRetryableStreamRecoveryFailure(new Error("unexpected EOF")), true);
  assert.equal(isRetryableStreamRecoveryFailure(new Error("connection reset by peer")), true);
  assert.equal(isRetryableStreamRecoveryFailure(new Error("timeout: per read")), true);
  assert.equal(
    isRetryableStreamRecoveryFailure(
      Object.assign(new Error("stream failed"), {
        context: { reason: "network_error", retryable: true },
      }),
    ),
    true,
  );
  assert.equal(
    isRetryableStreamRecoveryFailure(
      Object.assign(new Error("stream failed"), {
        cause: new Error("Peer disconnected"),
        context: { reason: "unknown", retryable: false },
      }),
    ),
    true,
  );
});

test("isRetryableStreamRecoveryFailure does not recover terminal model rejection or unknown errors", () => {
  assert.equal(
    isRetryableStreamRecoveryFailure(
      Object.assign(
        new Error(
          "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.",
        ),
        {
          context: { code: "model_not_found", reason: "invalid_request", retryable: false },
        },
      ),
    ),
    false,
  );
  assert.equal(
    isRetryableStreamRecoveryFailure(
      Object.assign(new Error("Invalid parameter"), {
        context: { reason: "unknown", retryable: false },
      }),
    ),
    false,
  );
});

test("stopActiveForegroundExecution propagates ExternalTurnFaultError as TurnError instead of user cancel", () => {
  const runtime = {
    activeForegroundExecution: undefined,
    backgroundCompact: undefined,
    logger: undefined,
  } as unknown as AgentRuntimeInternal;
  const state = beginForegroundExecution.call(runtime, {
    id: "cmd-1",
    mode: "prompt",
    traceContext: { traceId: "trace-1" },
  } as unknown as RuntimeCommand);

  const fault = createExternalTurnFaultError("proto.payloadTooLarge");
  const result = stopActiveForegroundExecution.call(runtime, {
    reason: "proto.payloadTooLarge",
    abortReason: fault,
  });
  assert.deepEqual(result, { kind: "stopped", foregroundExecutionId: "cmd-1" });
  assert.equal(state.controller.signal.aborted, true);
  assert.strictEqual(state.controller.signal.reason, fault);

  const coreError = createTurnFailureError(
    new Error("aborted"),
    state.controller.signal,
    "Turn execution failed",
  );
  assert.notEqual(coreError.type, "turn_cancelled");
  assert.equal(coreError.message, "proto.payloadTooLarge");
  assert.strictEqual(coreError.cause, fault);
});
