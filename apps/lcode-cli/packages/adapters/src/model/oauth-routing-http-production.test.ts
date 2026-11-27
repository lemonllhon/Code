import assert from "node:assert/strict";
import test from "node:test";
import { APICallError } from "ai";
import { createRegistryProviderConfig, parseProviderConfig } from "@lcode/provider";
import {
  AiSdkModelExecution,
  createProviderBusinessErrorFetch,
  isProviderBusinessError,
} from "./model-execution.js";
import { classifyModelFailure } from "./failure-classifier.js";
import { getResponseHeaders, getStatusCode } from "./failure-inspection.js";
import { retryAllowedByFailurePolicy } from "./workflow-model-failure-policy.js";

for (const [providerId, kind, status, code, message] of [
  ["oauth:workbuddy", "anthropic", 403, "workbuddy_channel_rejected", "WorkBuddy did not approve this request channel."],
  ["oauth:workbuddy-ai", "openai-compatible", 400, "workbuddy_system_prompt_required", "WorkBuddy requires a system prompt as the first Chat Completions message."],
] as const) {
  test(`${providerId} keeps the terminal WorkBuddy diagnostic through the production adapter`, async () => {
    const wrapped = createProviderBusinessErrorFetch({
      providerId,
      providerKind: kind,
      localRouting: true,
      fetch: async () => Response.json(
        { error: { code, message, upstream_code: 11128, request_id: "fixture-request" } }, { status },
      ),
    });
    await assert.rejects(() => wrapped("http://127.0.0.1:19731/v1/chat/completions"), (error) => {
      assert.ok(isProviderBusinessError(error));
      assert.equal(error.providerCode, code);
      assert.equal(error.providerRequestId, "fixture-request");
      assert.equal((error.responseBodySummary?.error as { upstream_code?: unknown })?.upstream_code, 11128);
      const failure = classifyModelFailure(error);
      assert.equal(failure.statusCode, status);
      assert.equal(failure.reason, "invalid_request");
      assert.equal(failure.message, message);
      assert.equal(failure.retryable, false);
      assert.equal(retryAllowedByFailurePolicy(failure, undefined, code), false);
      return true;
    });
  });
}

const routing = {
  code: "route-cooling",
  scope: "account",
  phase: "admission",
  dispatch: "unsent",
  retryAt: 1000,
  recoveryState: "cooling",
} as const;
const envelope = {
  error: {
    code: routing.code,
    type: "routing_error",
    message: routing.code,
    retryable: true,
    routing,
  },
};
const headers = { "x-zcode-routing-reason": routing.code, "retry-after": "1" };

for (const protocol of [
  "openai-chat-completions",
  "openai-responses",
  "anthropic-messages",
] as const)
  for (const mode of ["generate", "stream"] as const)
    test(`${protocol} ${mode}: production OAuth binding preserves validated routing HTTP errors`, async () => {
      let requests = 0;
      const execution = new AiSdkModelExecution(
        { env: {} },
        {
          transport: async () => {
            requests++;
            return Response.json(envelope, { status: 503, headers });
          },
        },
      );
      try {
        const config = createRegistryProviderConfig(
          parseProviderConfig({
            group: "standard-personal",
            access: { type: "oauth-account", channelId: "copilot" },
            api: { type: protocol, baseUrl: "https://fixture.invalid/v1" },
          }),
        );
        assert.ok(config.ok);
        const resolved = execution
          .bindModel({
            providerId: "oauth:fixture",
            modelId: "fixture",
            providerConfig: config.config,
            supportsJsonSchemaOutput: false,
            optionSpecs: {
              reasoningLevel: { map: "{}" },
              maxOutputTokens: { map: '{"max_tokens": maxOutputTokens}' },
            },
          })
          .resolveRequest({
            options: { reasoningLevel: "off", maxOutputTokens: 16 },
            requestAuth: { apiKey: "fixture-ticket", baseURL: "http://127.0.0.1:19731/v1" },
          });
        const model = resolved.model as unknown as {
          doGenerate(input: unknown): Promise<unknown>;
          doStream(input: unknown): Promise<unknown>;
        };
        const prompt = [{ role: "user", content: [{ type: "text", text: "fixture" }] }];
        await assert.rejects(
          () => (mode === "generate" ? model.doGenerate({ prompt }) : model.doStream({ prompt })),
          (error) => {
            assert.ok(APICallError.isInstance(error));
            assert.equal(getStatusCode(error), 503);
            assert.equal(getResponseHeaders(error)?.["retry-after"], "1");
            assert.equal(getResponseHeaders(error)?.["x-zcode-routing-reason"], routing.code);
            assert.deepEqual(JSON.parse(error.responseBody!), envelope);
            const classified = classifyModelFailure(error);
            assert.deepEqual(classified.routing, routing);
            assert.equal(classified.retryable, true);
            assert.equal(classified.retryAfterMs, 1000);
            return true;
          },
        );
        assert.equal(requests, 1, "SDK never replays the physical attempt");
      } finally {
        await execution.disposeAndWait();
      }
    });

const invalidCases = [
  { name: "ordinary provider spoof", localRouting: false },
  {
    name: "ordinary provider spoof without body code",
    localRouting: false,
    error: { ...envelope.error, code: undefined },
  },
  { name: "missing body code", error: { ...envelope.error, code: undefined } },
  { name: "zero body code", error: { ...envelope.error, code: 0 } },
  { name: "missing routing header", headers: { "retry-after": "1" } },
  {
    name: "mismatched routing header",
    headers: { ...headers, "x-zcode-routing-reason": "quota-exhausted" },
  },
  { name: "mismatched body code", error: { ...envelope.error, code: "quota-exhausted" } },
  {
    name: "mismatched metadata code",
    error: { ...envelope.error, routing: { ...routing, code: "quota-exhausted" } },
  },
  { name: "wrong error type", error: { ...envelope.error, type: "provider_error" } },
  {
    name: "unknown metadata field",
    error: { ...envelope.error, routing: { ...routing, token: "fixture-only" } },
  },
  {
    name: "invalid metadata scope",
    error: { ...envelope.error, routing: { ...routing, scope: "global" } },
  },
  {
    name: "invalid retry timestamp",
    error: { ...envelope.error, routing: { ...routing, retryAt: -1 } },
  },
  {
    name: "invalid dispatch",
    error: { ...envelope.error, routing: { ...routing, dispatch: "never" } },
  },
  { name: "missing metadata", error: { ...envelope.error, routing: undefined } },
  { name: "inconsistent retryable flag", error: { ...envelope.error, retryable: false } },
  { name: "inconsistent HTTP status", status: 409 },
  { name: "successful provider envelope", status: 200 },
];
for (const fixture of invalidCases)
  test(`${fixture.name}: routing JSON cannot gain local unsent privileges`, async () => {
    const wrapped = createProviderBusinessErrorFetch({
      providerId: "fixture",
      providerKind: "openai-compatible",
      localRouting: fixture.localRouting ?? true,
      fetch: async () =>
        Response.json(
          { error: fixture.error ?? envelope.error },
          { status: fixture.status ?? 503, headers: fixture.headers ?? headers },
        ),
    });
    await assert.rejects(
      () => wrapped("https://fixture.invalid/v1/chat/completions"),
      (error) => {
        assert.ok(isProviderBusinessError(error));
        assert.equal(classifyModelFailure(error).routing, undefined);
        assert.equal(getResponseHeaders(error)?.["x-zcode-routing-reason"], undefined);
        assert.equal(getResponseHeaders(error)?.["retry-after"], "1");
        return true;
      },
    );
  });

test("validated local routing returns the original HTTP response without consuming its body", async () => {
  const response = Response.json(envelope, { status: 503, headers });
  const wrapped = createProviderBusinessErrorFetch({
    providerId: "oauth:fixture",
    providerKind: "openai-compatible",
    localRouting: true,
    fetch: async () => response,
  });
  assert.equal(await wrapped("http://127.0.0.1:19731/v1/chat/completions"), response);
  assert.equal(response.bodyUsed, false);
  assert.deepEqual(await response.json(), envelope);
});
