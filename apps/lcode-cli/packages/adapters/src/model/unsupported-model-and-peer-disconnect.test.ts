import assert from "node:assert/strict";
import test from "node:test";
import { APICallError } from "ai";
import { ModelErrorCode } from "@lcode/contracts";
import { classifyModelFailure } from "./failure-classifier.js";
import { ProviderBusinessError } from "./model-execution.js";
import { routingFailure } from "./routing-feedback.js";

test("unsupported model structured codes fast-fail with status 400 and never trigger 5xx route cooling", () => {
  for (const code of ["model_not_supported", "model_not_found", "unsupported_model"]) {
    for (const status of [undefined, 200, 400, 404, 500] as const) {
      const error = new ProviderBusinessError({
        providerId: "oauth:plugin-lemon-codex",
        providerKind: "openai",
        providerCode: code,
        providerMessage:
          "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.",
        responseStatus: status,
        statusCode: status,
      });
      const failure = classifyModelFailure(error);
      assert.equal(failure.code, ModelErrorCode.ModelNotFound);
      assert.equal(failure.reason, "invalid_request");
      assert.equal(failure.retryable, false);
      assert.equal(failure.statusCode, status === 404 ? 404 : 400);
      const usage = routingFailure(failure.statusCode, undefined, false, false);
      assert.equal(usage.statusCode, status === 404 ? 404 : 400);
    }
  }
});

test("mislabeled HTTP 500 or SSE server_error with unsupported model rejection fast-fails as 400", () => {
  const sseServerError = new ProviderBusinessError({
    providerId: "oauth:plugin-lemon-codex",
    providerKind: "openai",
    providerCode: "server_error",
    providerMessage:
      "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.",
    responseStatus: 500,
    statusCode: 500,
  });
  const sseFailure = classifyModelFailure(sseServerError);
  assert.equal(sseFailure.code, ModelErrorCode.ModelNotFound);
  assert.equal(sseFailure.reason, "invalid_request");
  assert.equal(sseFailure.retryable, false);
  assert.equal(sseFailure.statusCode, 400);

  const apiCall = new APICallError({
    message: "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.",
    url: "https://oauth.invalid/v1/responses",
    requestBodyValues: {},
    statusCode: 500,
    responseBody: JSON.stringify({
      error: {
        message:
          "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.",
        type: "server_error",
        code: "server_error",
      },
    }),
    isRetryable: true,
  });
  const apiFailure = classifyModelFailure(apiCall);
  assert.equal(apiFailure.code, ModelErrorCode.ModelNotFound);
  assert.equal(apiFailure.reason, "invalid_request");
  assert.equal(apiFailure.retryable, false);
  assert.equal(apiFailure.statusCode, 400);
});

test("mid-stream Peer disconnected and timeout_error classify as retryable network/timeout on SSE boundary", () => {
  for (const status of [undefined, 200, 500] as const) {
    const peerDisconnect = new ProviderBusinessError({
      providerId: "oauth:plugin-lemon-codex",
      providerKind: "openai",
      providerCode: "server_error",
      providerMessage: "Peer disconnected",
      responseStatus: status,
      statusCode: status,
    });
    const peerFailure = classifyModelFailure(peerDisconnect);
    assert.equal(peerFailure.reason, "network_error");
    assert.equal(peerFailure.retryable, true);

    const structuredNetwork = new ProviderBusinessError({
      providerId: "oauth:plugin-lemon-codex",
      providerKind: "openai",
      providerCode: "network_error_retryable",
      providerMessage: "Peer disconnected",
      responseStatus: status,
      statusCode: status,
    });
    const netFailure = classifyModelFailure(structuredNetwork);
    assert.equal(netFailure.reason, "network_error");
    assert.equal(netFailure.retryable, true);

    const structuredTimeout = new ProviderBusinessError({
      providerId: "oauth:plugin-lemon-codex",
      providerKind: "openai",
      providerCode: "timeout_error",
      providerMessage: "timeout: per read",
      responseStatus: status,
      statusCode: status,
    });
    const timeoutFailure = classifyModelFailure(structuredTimeout);
    assert.equal(timeoutFailure.code, ModelErrorCode.ModelRequestTimeout);
    assert.equal(timeoutFailure.reason, "timeout");
    assert.equal(timeoutFailure.retryable, true);
  }

  // 确定性 4xx 业务拒收不能因文案或错误码误降级为网络/超时可重试。
  const badRequest = new ProviderBusinessError({
    providerId: "fixture",
    providerKind: "openai",
    providerCode: "timeout_error",
    providerMessage: "Peer disconnected",
    responseStatus: 400,
    statusCode: 400,
  });
  const badFailure = classifyModelFailure(badRequest);
  assert.equal(badFailure.reason, "invalid_request");
  assert.equal(badFailure.retryable, false);
});
