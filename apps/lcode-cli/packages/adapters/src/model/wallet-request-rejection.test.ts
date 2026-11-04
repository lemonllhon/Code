import assert from "node:assert/strict";
import test from "node:test";
import { APICallError } from "@ai-sdk/provider";
import { createPhysicalRequestAccounting, ModelRetryBudget } from "@lcode/contracts";
import {
  ApiKeyAccessConfig,
  ProviderApiConfig,
  ProviderConfig,
  type RegistryProviderConfig,
} from "@lcode/provider";
import { classifyModelFailure, inspectProviderFailure } from "./failure-classifier.js";
import { getHttpResponseStatus } from "./failure-inspection.js";
import { AiSdkModelExecution, readProviderBusinessFailureFromBody } from "./model-execution.js";
import { runGenerateText } from "./runner-generate.js";
import { runStreamText } from "./runner-stream.js";
import {
  defaultRuntime,
  type AiSdkStreamTextOptions,
  type ResolvedAiSdkModel,
} from "./runner-runtime.js";
import { resolveStreamFailureDecision } from "./runner-stream-failure-policy.js";
import { retryAllowedByFailurePolicy } from "./workflow-model-failure-policy.js";

const code = "wallet_request_not_supported";
const messageOnly = { message: code, type: "invalid_request_error" };

test("wallet refusal retains its stable identity across HTTP and parsed SDK errors", () => {
  for (const body of [
    messageOnly,
    { error: messageOnly, request_id: "fixture-request" },
    { error: { code, message: "fixture rejection" } },
    { error: { type: code } },
    { type: "response.failed", response: { error: messageOnly } },
  ]) {
    assert.equal(readProviderBusinessFailureFromBody(body)?.providerCode, code);
    for (const statusCode of [200, 400]) {
      const error = new APICallError({
        message: "SDK response failed",
        url: "https://example.test/v1/chat/completions",
        requestBodyValues: {},
        statusCode,
        data: body,
      });
      const failure = classifyModelFailure(error);
      assert.equal(failure.reason, "invalid_request");
      assert.equal(failure.code, "invalid_model_request");
      assert.equal(failure.retryable, false);
      assert.equal(failure.statusCode, 400);
      assert.equal(getHttpResponseStatus(error), statusCode);
      assert.equal(inspectProviderFailure(error).providerErrorCode, code);
      if ("request_id" in body)
        assert.equal(inspectProviderFailure(error).providerRequestId, "fixture-request");
      for (const budget of [undefined, ModelRetryBudget.Unbounded]) {
        assert.equal(retryAllowedByFailurePolicy(failure, budget, code), false);
        for (const committed of [false, true])
          assert.equal(
            resolveStreamFailureDecision({
              attempt: 1,
              maxAttempts: 3,
              emittedRetryBoundaryEvent: committed,
              error,
              failure,
              retryBudget: budget,
              responseHeaders: {},
            }).canRetry,
            false,
          );
      }
    }
  }
});

test("wallet detection does not treat provider content or approximate messages as error identity", () => {
  for (const body of [
    { message: code },
    { type: "invalid_request_error", message: `Documentation: ${code}` },
    { type: "other_error", message: code },
    { choices: [{ message: { content: code } }] },
    { response: { output: [{ code }] } },
    { type: "response.completed", response: { error: messageOnly } },
  ])
    assert.equal(readProviderBusinessFailureFromBody(body), undefined);
  assert.equal(classifyModelFailure({ code: "server_is_overloaded" }).retryable, true);
  assert.equal(classifyModelFailure({ statusCode: 429 }).retryable, true);
  const other = { error: { ...messageOnly, code: "rate_limit_error" } };
  assert.equal(readProviderBusinessFailureFromBody(other)?.providerCode, "rate_limit_error");
  assert.equal(classifyModelFailure({ ...messageOnly, code: "rate_limit_error" }).retryable, true);
  assert.equal(classifyModelFailure(messageOnly).reason, "invalid_request");
});

for (const mode of ["generate", "stream"] as const)
  for (const sse of [false, true])
    for (const budget of [undefined, ModelRetryBudget.Unbounded])
      test(`${mode} wallet refusal (${sse ? "SSE" : "400 JSON"}, ${budget ?? "bounded"}) sends once`, async () => {
        let sent = 0;
        let active = 0;
        const controller = new AbortController();
        const execution = new AiSdkModelExecution(
          {},
          {
            transport: async () => {
              sent++;
              if (sent > 1) controller.abort();
              assert.equal(sent, 1, "terminal wallet refusal must never replay a POST");
              const body = { error: messageOnly, request_id: "fixture-request" };
              return sse
                ? new Response(`data: ${JSON.stringify(body)}\n\n`, {
                    headers: { "content-type": "text/event-stream" },
                  })
                : Response.json(body, { status: 400 });
            },
          },
        );
        const bound = execution.bindModel({
          providerId: "fixture",
          modelId: "fixture",
          providerConfig: new ProviderConfig({
            group: "standard-personal",
            api: new ProviderApiConfig({
              type: "openai-chat-completions",
              baseUrl: "https://example.test/v1",
            }),
            access: new ApiKeyAccessConfig({
              apiKeys: [{ id: "fixture-key", apiKey: "fixture", enabled: true }],
            }),
          }) as RegistryProviderConfig,
          supportsJsonSchemaOutput: false,
          optionSpecs: { reasoningLevel: { map: "{}" }, maxOutputTokens: { map: "{}" } },
        });
        const resolveModel = () =>
          ({
            ...bound.resolveRequest({ options: { maxOutputTokens: 20, reasoningLevel: "medium" } }),
            properties: {
              contextWindow: 100,
              inputFormat: { supportsText: true },
              outputFormat: { supportsText: true },
              supportsToolCall: true,
            },
          }) as unknown as ResolvedAiSdkModel;
        const accounting = createPhysicalRequestAccounting({
          maxRequests: 3,
          maxReservedTokens: 480,
        });
        const input = {
          env: { LCODE_RUNTIME_ENV: "test" },
          modelIoFullRetentionEnabled: false,
          request: {
            messages: [{ role: "user" as const, content: "synthetic" }],
            maxOutputTokens: 20,
            modelRetryBudget: budget,
            abortSignal: controller.signal,
            modelRequestAdmission: {
              acquire: async () => {
                active++;
                return {
                  publish() {},
                  release() {
                    active--;
                  },
                };
              },
            },
          },
          resolveModel,
          resolved: resolveModel(),
          runtime: {
            ...defaultRuntime,
            streamText: (options: AiSdkStreamTextOptions) =>
              defaultRuntime.streamText({ ...options, onError: () => {} }),
          },
          retry: { maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0, backoffFactor: 1, jitter: false },
          statusSink: accounting,
          physicalRequestAccounting: accounting,
          streamIdleTimeoutMs: 1000,
        };
        try {
          await assert.rejects(
            async () => {
              if (mode === "generate") await runGenerateText(input);
              else
                for await (const _event of runStreamText(input)) {
                  /* consume actual runner */
                }
            },
            (error: unknown) => {
              const typed = error as Error & { context: Record<string, unknown> };
              assert.equal(typed.context.providerCode, code);
              assert.equal(typed.context.reason, "invalid_request");
              assert.equal(typed.context.retryable, false);
              assert.equal(typed.context.retryDisposition, "terminal");
              assert.equal(typed.context.providerRequestId, "fixture-request");
              assert.equal(typed.context.statusCode, 400);
              assert.equal(typed.context.responseStatus, sse ? 200 : 400);
              return true;
            },
          );
          assert.equal(sent, 1);
          assert.equal(active, 0);
          assert.equal(accounting.snapshot().requests.length, 1);
        } finally {
          await execution.disposeAndWait();
        }
      });
