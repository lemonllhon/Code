import assert from "node:assert/strict";
import test from "node:test";
import { ModelRetryBudget } from "@lcode/contracts";
import { classifyModelFailure, inspectProviderFailure } from "./failure-classifier.js";
import { ProviderBusinessError } from "./model-execution.js";
import { resolveStreamFailureDecision } from "./runner-stream-failure-policy.js";
import {
  resolveWorkflowModelFailurePolicy,
  retryAllowedByFailurePolicy,
} from "./workflow-model-failure-policy.js";

for (const kind of ["transport", "invalid", "read"]) {
  test(`unknown tool acknowledgement (${kind}) stops normal and workflow retries`, () => {
    const code = "tool_ack_unconfirmed_" + kind;
    const error = new ProviderBusinessError({
      providerId: "oauth:plugin-lemon-codex",
      providerKind: "openai-compatible",
      providerCode: code,
      providerMessage: "无法确认工具结果是否已送达。",
      responseStatus: 409,
      statusCode: 409,
    });
    const failure = classifyModelFailure(error);
    assert.equal(inspectProviderFailure(error).providerErrorCode, code);
    assert.equal(failure.retryable, false);
    assert.deepEqual(resolveWorkflowModelFailurePolicy(failure, code), {
      decision: "stop",
      kind: "other",
    });
    for (const budget of [undefined, ModelRetryBudget.Unbounded]) {
      assert.equal(retryAllowedByFailurePolicy(failure, budget, code), false);
      assert.equal(
        resolveStreamFailureDecision({
          attempt: 1,
          maxAttempts: 3,
          emittedRetryBoundaryEvent: false,
          error,
          failure,
          retryBudget: budget,
          responseHeaders: {},
        }).canRetry,
        false,
      );
    }
    assert.deepEqual(resolveWorkflowModelFailurePolicy(failure, "continuation_conflict"), {
      decision: "retry",
    });
  });
}
