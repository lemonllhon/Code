import assert from "node:assert/strict";
import test from "node:test";
import { APICallError } from "@ai-sdk/provider";
import { ModelRetryBudget } from "@lcode/contracts";
import { classifyModelFailure, inspectProviderFailure } from "./failure-classifier.js";
import { ProviderBusinessError, readProviderBusinessFailureFromBody } from "./model-execution.js";
import { resolveStreamFailureDecision } from "./runner-stream-failure-policy.js";
import {
  resolveWorkflowModelFailurePolicy,
  retryAllowedByFailurePolicy,
} from "./workflow-model-failure-policy.js";

for (const code of [
  "tool_ack_unconfirmed_transport",
  "tool_ack_unconfirmed_invalid",
  "tool_ack_unconfirmed_read",
  "thread_observation_lost",
]) {
  test(`${code} stops normal and workflow retries`, () => {
    const status = code === "thread_observation_lost" ? 200 : 409;
    const error = new ProviderBusinessError({
      providerId: "oauth:plugin-lemon-codex",
      providerKind: "openai-compatible",
      providerCode: code,
      providerMessage: "无法确认工具结果是否已送达。",
      responseStatus: status,
      statusCode: status,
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

  test(`${code} survives a parsed Responses failure with HTTP 200`, () => {
    const message = "请先核实原任务的执行结果。";
    const data = { type: "response.failed", response: { error: { code, message } } };
    assert.equal(readProviderBusinessFailureFromBody(data)?.providerCode, code);
    const error = new APICallError({
      message: "SDK response failed",
      url: "https://example.test/v1/responses",
      requestBodyValues: {},
      statusCode: 200,
      data,
    });
    const failure = classifyModelFailure(error);
    assert.equal(inspectProviderFailure(error).providerErrorCode, code);
    assert.equal(inspectProviderFailure(error).providerErrorMessage, message);
    assert.equal(failure.retryable, false);
    assert.equal(retryAllowedByFailurePolicy(failure, ModelRetryBudget.Unbounded, code), false);
  });
}

test("responses only stop for known error codes, never message text or output", () => {
  for (const body of [
    { type: "response.failed", response: { error: { message: "thread_observation_lost" } } },
    { type: "response.failed", response: { error: { code: "thread_observation_lost_extra" } } },
    { type: "response.failed", response: { error: { code: "continuation_conflict" } } },
    { type: "response.completed", response: { error: { code: "thread_observation_lost" } } },
    { type: "response.failed", response: { output: [{ code: "tool_ack_unconfirmed_read" }] } },
  ]) {
    assert.equal(readProviderBusinessFailureFromBody(body), undefined);
  }
});
