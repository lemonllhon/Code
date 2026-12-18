import assert from "node:assert/strict";
import test from "node:test";
import { APICallError } from "@ai-sdk/provider";
import {
  createPhysicalRequestAccounting,
  createTraceId,
  type LogContext,
  type Logger,
} from "@lcode/contracts";
import {
  ApiKeyAccessConfig,
  ProviderApiConfig,
  ProviderConfig,
  type RegistryProviderConfig,
} from "@lcode/provider";
import { classifyModelFailure, inspectProviderFailure } from "./failure-classifier.js";
import { AiSdkModelExecution } from "./model-execution.js";
import { runGenerateText } from "./runner-generate.js";
import { toAdapterError } from "./runner-retry.js";
import {
  defaultRuntime,
  type ResolveRunnerModel,
  type ResolvedAiSdkModel,
} from "./runner-runtime.js";
import { createStatusContext, publishModelStatus } from "./runner-status.js";
import { runStreamText } from "./runner-stream.js";

function createFixtureStatusContext() {
  return createStatusContext({
    maxAttempts: 2,
    request: {
      messages: [{ role: "user", content: "fixture" }],
      metadata: { traceId: createTraceId() },
    },
    resolved: {
      baseURL: "https://anthropic-proxy.example.test/v1",
      modelId: "workbuddy/deepseek-v4.1-flash",
      providerId: "fixture-anthropic",
      providerKind: "anthropic",
    } as unknown as ResolvedAiSdkModel,
    transport: "sse",
  });
}

test("Anthropic HTTP 400 structured error preserves sanitized message, error type code, and request id", async () => {
  const error = new APICallError({
    message: "WorkBuddy: Invalid request parameters (HTTP 400, code 11133)",
    url: "https://anthropic-proxy.example.test/v1/messages",
    requestBodyValues: {},
    statusCode: 400,
    responseHeaders: { "request-id": "req_header_fallback" },
    responseBody: JSON.stringify({
      type: "error",
      error: {
        type: "invalid_request_error",
        message: "WorkBuddy: Invalid request parameters (HTTP 400, code 11133)",
      },
      request_id: "req_fixture_400",
    }),
    data: {
      type: "error",
      error: {
        type: "invalid_request_error",
        message: "WorkBuddy: Invalid request parameters (HTTP 400, code 11133)",
      },
      request_id: "req_fixture_400",
    },
  });

  const failure = classifyModelFailure(error);
  assert.equal(failure.reason, "invalid_request");
  assert.equal(failure.code, "invalid_model_request");
  assert.equal(failure.retryable, false);
  assert.equal(failure.statusCode, 400);
  assert.equal(failure.message, "WorkBuddy: Invalid request parameters (HTTP 400, code 11133)");

  const details = inspectProviderFailure(error);
  assert.deepEqual(details, {
    providerErrorCode: "invalid_request_error",
    providerErrorMessage: "WorkBuddy: Invalid request parameters (HTTP 400, code 11133)",
    providerRequestId: "req_fixture_400",
  });

  const statusContext = createFixtureStatusContext();
  const adapterError = toAdapterError(error, failure, statusContext, 1);
  assert.equal(
    adapterError.message,
    "WorkBuddy: Invalid request parameters (HTTP 400, code 11133)",
  );
  assert.equal(adapterError.context?.providerCode, "invalid_request_error");
  assert.equal(adapterError.context?.providerRequestId, "req_fixture_400");
  assert.equal(adapterError.context?.source, "provider");

  const warnLogs: LogContext[] = [];
  const logger: Logger = {
    child: () => logger,
    debug() {},
    info() {},
    error() {},
    warn(_msg, ctx) {
      if (ctx) warnLogs.push(ctx);
    },
  };
  await publishModelStatus(
    {
      ...statusContext,
      attempt: 1,
      durationMs: 45,
      message: failure.message,
      providerErrorCode: details.providerErrorCode,
      reason: failure.reason,
      retryable: false,
      statusCode: 400,
      timestamp: new Date().toISOString(),
      type: "model_request_failed",
    },
    { logger },
  );
  await publishModelStatus(
    {
      ...statusContext,
      attempt: 1,
      durationMs: 12,
      message: "bad",
      providerErrorCode: "unsafe free text code!",
      reason: failure.reason,
      retryable: false,
      statusCode: 400,
      timestamp: new Date().toISOString(),
      type: "model_request_failed",
    },
    { logger },
  );

  assert.equal(warnLogs[0]?.providerErrorCode, "invalid_request_error");
  assert.equal(
    warnLogs[0]?.statusMessage,
    "WorkBuddy: Invalid request parameters (HTTP 400, code 11133)",
  );
  assert.equal(warnLogs[1]?.providerErrorCode, undefined);
});

test("Gateway detail JSON and Pydantic 422 detail array preserve structured messages while HTML 400 and secrets stay redacted", () => {
  const stringDetailError = new APICallError({
    message: "Bad Request",
    url: "https://anthropic-proxy.example.test/v1/messages",
    requestBodyValues: {},
    statusCode: 400,
    responseHeaders: { "x-request-id": "gw-req-42" },
    responseBody: JSON.stringify({
      detail:
        "Upstream rejected Bearer tok_live_secret123 key sk-proj-abcdefgh12345678 at https://alice:hunter2@gateway.example.test/v1/messages",
    }),
  });
  const redactedFailure = classifyModelFailure(stringDetailError);
  assert.equal(
    redactedFailure.message,
    "Upstream rejected Bearer [REDACTED] key [REDACTED] at https://[REDACTED]@gateway.example.test/v1/messages",
  );
  assert.equal(inspectProviderFailure(stringDetailError).providerRequestId, "gw-req-42");

  const pydanticArrayError = new APICallError({
    message: "Unprocessable Entity",
    url: "https://anthropic-proxy.example.test/v1/messages",
    requestBodyValues: {},
    statusCode: 422,
    responseBody: JSON.stringify({
      detail: [
        {
          loc: ["body", "max_tokens"],
          msg: "Input should be less than or equal to 65536",
          type: "less_than_equal",
        },
      ],
    }),
  });
  assert.equal(
    classifyModelFailure(pydanticArrayError).message,
    "max_tokens: Input should be less than or equal to 65536",
  );

  const rawHtmlError = new APICallError({
    message: "400 Bad Request",
    url: "https://anthropic-proxy.example.test/v1/messages",
    requestBodyValues: {},
    statusCode: 400,
    responseBody: "<html><body><h1>400 Bad Request</h1>token=secret</body></html>",
  });
  assert.equal(classifyModelFailure(rawHtmlError).message, "Provider rejected the model request.");
  assert.deepEqual(inspectProviderFailure(rawHtmlError), {});
});

for (const mode of ["generate", "stream"] as const) {
  for (const scenario of ["anthropic-gt", "pydantic-lte"] as const) {
    test(`anthropic-messages auto-reduces max_tokens once on ${scenario} ceiling rejection (${mode})`, async () => {
      const seenBudgets: number[] = [];
      const ceiling = scenario === "anthropic-gt" ? 128000 : 65536;
      const execution = new AiSdkModelExecution(
        {},
        {
          transport: async (request, init) => {
            const rawBody =
              request instanceof Request ? await request.text() : String(init?.body ?? "{}");
            const parsed = JSON.parse(rawBody) as {
              max_tokens?: number;
              stream?: boolean;
            };
            seenBudgets.push(parsed.max_tokens ?? -1);
            if ((parsed.max_tokens ?? 0) > ceiling) {
              return scenario === "anthropic-gt"
                ? Response.json(
                    {
                      type: "error",
                      error: {
                        type: "invalid_request_error",
                        message: `max_tokens: ${parsed.max_tokens} > ${ceiling}, which is the maximum allowed number of output tokens for this model`,
                      },
                    },
                    { status: 400 },
                  )
                : Response.json(
                    {
                      detail: `max_tokens: Input should be less than or equal to ${ceiling}`,
                    },
                    { status: 422 },
                  );
            }

            if (parsed.stream) {
              const sse = [
                `event: message_start\ndata: ${JSON.stringify({
                  type: "message_start",
                  message: {
                    id: "msg_fixture",
                    type: "message",
                    role: "assistant",
                    model: "workbuddy/deepseek-v4.1-flash",
                    content: [],
                    stop_reason: null,
                    stop_sequence: null,
                    usage: { input_tokens: 10, output_tokens: 1 },
                  },
                })}\n\n`,
                `event: content_block_start\ndata: ${JSON.stringify({
                  type: "content_block_start",
                  index: 0,
                  content_block: { type: "text", text: "" },
                })}\n\n`,
                `event: content_block_delta\ndata: ${JSON.stringify({
                  type: "content_block_delta",
                  index: 0,
                  delta: { type: "text_delta", text: "recovered-ok" },
                })}\n\n`,
                `event: content_block_stop\ndata: ${JSON.stringify({
                  type: "content_block_stop",
                  index: 0,
                })}\n\n`,
                `event: message_delta\ndata: ${JSON.stringify({
                  type: "message_delta",
                  delta: { stop_reason: "end_turn", stop_sequence: null },
                  usage: { output_tokens: 3 },
                })}\n\n`,
                `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
              ].join("");
              return new Response(sse, {
                status: 200,
                headers: { "content-type": "text/event-stream" },
              });
            }

            return Response.json({
              id: "msg_fixture",
              type: "message",
              role: "assistant",
              model: "workbuddy/deepseek-v4.1-flash",
              content: [{ type: "text", text: "recovered-ok" }],
              stop_reason: "end_turn",
              stop_sequence: null,
              usage: { input_tokens: 10, output_tokens: 3 },
            });
          },
        },
      );

      const bound = execution.bindModel({
        providerId: "fixture-anthropic",
        modelId: "workbuddy/deepseek-v4.1-flash",
        providerConfig: new ProviderConfig({
          group: "standard-personal",
          api: new ProviderApiConfig({
            type: "anthropic-messages",
            baseUrl: "https://anthropic-proxy.example.test/v1",
          }),
          access: new ApiKeyAccessConfig({
            apiKeys: [{ id: "fixture-key", apiKey: "fixture", enabled: true }],
          }),
        }) as RegistryProviderConfig,
        supportsJsonSchemaOutput: false,
        optionSpecs: {
          reasoningLevel: { map: "{}" },
          maxOutputTokens: { map: "{'max_tokens': maxOutputTokens}" },
        },
      });

      const resolveModelWithBudget = (maxOutputTokens?: number) =>
        ({
          ...bound.resolveRequest({
            options: {
              maxOutputTokens: maxOutputTokens ?? 384000,
              reasoningLevel: "medium",
            },
          }),
          properties: {
            contextWindow: 200000,
            inputFormat: { supportsText: true },
            outputFormat: { supportsText: true },
            supportsToolCall: true,
          },
        }) as unknown as ResolvedAiSdkModel;
      const resolveRunnerModel: ResolveRunnerModel = (_requestAuth, _speed, maxOutputTokens) =>
        resolveModelWithBudget(maxOutputTokens);

      const accounting = createPhysicalRequestAccounting({
        maxRequests: 4,
        maxReservedTokens: 1_000_000,
      });

      const baseInput = {
        env: { LCODE_RUNTIME_ENV: "test" },
        modelIoFullRetentionEnabled: false,
        request: {
          messages: [{ role: "user" as const, content: "ping" }],
          maxOutputTokens: 384000,
          physicalRequestAccounting: accounting,
        },
        resolveModel: resolveRunnerModel,
        resolved: resolveModelWithBudget(384000),
        retry: {
          maxAttempts: 2,
          baseDelayMs: 0,
          maxDelayMs: 0,
          backoffFactor: 1,
          jitter: false,
        },
        runtime: defaultRuntime,
      };

      if (mode === "generate") {
        const result = await runGenerateText(baseInput);
        assert.equal(result.text, "recovered-ok");
      } else {
        const chunks: string[] = [];
        for await (const event of runStreamText({ ...baseInput, streamIdleTimeoutMs: 5_000 })) {
          if (event.type === "text_delta") chunks.push(event.text);
        }
        assert.equal(chunks.join(""), "recovered-ok");
      }

      assert.deepEqual(seenBudgets, [384000, ceiling]);
    });
  }
}
