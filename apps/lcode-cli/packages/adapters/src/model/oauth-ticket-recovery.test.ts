import assert from "node:assert/strict";
import test from "node:test";
import { AiSdkModelExecution } from "./model-execution.js";
import { createRegistryProviderConfig, parseProviderConfig } from "@lcode/provider";
import {
  ModelRetryBudget,
  type ModelNetworkStatusEvent,
  type ModelRequestAuth,
  type ModelProperties,
} from "@lcode/contracts";
import { inspectWorkflowModelFailure } from "./workflow-model-failure-policy.js";
import { runGenerateText } from "./runner-generate.js";
import { runStreamText } from "./runner-stream.js";
import { defaultRuntime, type AiSdkStreamTextOptions } from "./runner-runtime.js";
import { PROVIDER_OAUTH_TICKET_EXPIRY_HEADER } from "@lcode/shared";

const scenarios = [
  "recover",
  "repeat",
  "single-attempt",
  "cancel",
  "legacy-expiry",
  "dispatch-unknown",
  "duplicate-attempt",
  "unbound",
  "redirected",
] as const;
const expiry = { code: "attempt-expired", phase: "admission", dispatch: "unsent" };
const properties: ModelProperties = {
  requiresMfjsToolSchema: false,
  contextWindow: 1024,
  inputFormat: {
    supportsText: true,
    supportsImage: false,
    supportsVideo: false,
    supportsAudio: false,
    supportsPdf: false,
  },
  outputFormat: { supportsText: true },
  supportsToolCall: false,
  supportsJsonSchemaOutput: false,
  supportsNativeWebSearch: false,
  supportsMidConversationSystem: false,
};
const reply =
  [
    'data: {"id":"fixture","choices":[{"index":0,"delta":{"role":"assistant","content":"recovered"},"finish_reason":null}]}',
    'data: {"id":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
    "data: [DONE]",
  ].join("\n\n") + "\n\n";

for (const mode of ["generate", "stream"] as const) {
  for (const scenario of scenarios) {
    test(`${mode}: OAuth Host ticket recovery (${scenario})`, async (t) => {
      const requests: string[] = [];
      let tickets = 0;
      let modelPosts = 0;
      const feedback: string[] = [];
      const controller = new AbortController();
      const execution = new AiSdkModelExecution(
        { env: {} },
        {
          transport: async (input, init) => {
            const request = new Request(input, init);
            const authorization = request.headers.get("authorization") ?? "";
            if (new URL(request.url).pathname.endsWith("/routing/usage")) {
              feedback.push(authorization);
              return new Response(null, { status: 204 });
            }
            requests.push(authorization);
            if (requests.length === 1 || scenario === "repeat") {
              const routing =
                scenario === "dispatch-unknown"
                  ? { code: "dispatch-uncertain", phase: "dispatch", dispatch: "uncertain" }
                  : scenario === "duplicate-attempt"
                    ? { code: "attempt-already-dispatched", phase: "dispatch", dispatch: "sent" }
                    : expiry;
              const response = Response.json(
                {
                  error: {
                    code: routing.code,
                    type: "routing_error",
                    message: routing.code,
                    retryable: false,
                    routing,
                  },
                },
                {
                  status: 409,
                  headers: {
                    "x-zcode-routing-reason": routing.code,
                    ...(scenario === "legacy-expiry"
                      ? {}
                      : { [PROVIDER_OAUTH_TICKET_EXPIRY_HEADER]: "1" }),
                  },
                },
              );
              if (scenario === "redirected")
                Object.defineProperty(response, "redirected", { value: true });
              return response;
            }
            modelPosts++;
            return new Response(reply, { headers: { "content-type": "text/event-stream" } });
          },
        },
      );
      t.after(() => execution.disposeAndWait());
      const config = createRegistryProviderConfig(
        parseProviderConfig({
          group: "standard-personal",
          access: { type: "oauth-account", channelId: "workbuddy-ai" },
          api: { type: "openai-chat-completions", baseUrl: "https://fixture.invalid/v1" },
        }),
      );
      assert.ok(config.ok);
      const binding = execution.bindModel({
        providerId: "oauth:workbuddy-ai",
        modelId: "fixture",
        providerConfig: config.config,
        supportsJsonSchemaOutput: false,
        optionSpecs: {
          reasoningLevel: { map: "{}" },
          maxOutputTokens: { map: '{"max_tokens": maxOutputTokens}' },
        },
      });
      const resolveModel = (requestAuth?: ModelRequestAuth) => ({
        ...binding.resolveRequest({
          options: { reasoningLevel: "off", maxOutputTokens: 16 },
          requestAuth,
        }),
        properties,
      });
      const events: ModelNetworkStatusEvent[] = [];
      const input = {
        env: { LCODE_RUNTIME_ENV: "test" },
        modelIoFullRetentionEnabled: false,
        resolved: resolveModel(),
        resolveModel,
        runtime: {
          ...defaultRuntime,
          streamText: (options: AiSdkStreamTextOptions) =>
            defaultRuntime.streamText({ ...options, onError: () => {} }),
        },
        retry: { maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0, backoffFactor: 1, jitter: false },
        request: {
          messages: [{ role: "user" as const, content: "fixture" }],
          maxOutputTokens: 16,
          abortSignal: controller.signal,
          ...(scenario === "repeat" || scenario === "dispatch-unknown"
            ? { modelRetryBudget: ModelRetryBudget.Unbounded }
            : {}),
          ...(scenario === "single-attempt"
            ? { modelRetryBudget: ModelRetryBudget.SingleAttempt }
            : {}),
          refreshRuntimeHeadersBeforeAttempt: async () => ({
            headersApplied: true,
            requestAuth: {
              apiKey: `ticket-${++tickets}`,
              baseURL:
                scenario === "unbound" ? "https://fixture.invalid/v1" : "http://127.0.0.1:19731/v1",
              routingFeedback: true,
            },
          }),
        },
        statusSink: {
          publish: (event: ModelNetworkStatusEvent) => {
            events.push(event);
            if (scenario === "cancel" && event.type === "model_retry_scheduled") controller.abort();
          },
        },
        streamIdleTimeoutMs: 1000,
      };
      const run = async () => {
        if (mode === "generate") return (await runGenerateText(input)).text;
        let text = "";
        for await (const event of runStreamText(input)) {
          if (event.type === "text_delta") text += event.text;
          if (event.type === "error") throw event.error;
        }
        return text;
      };
      if (scenario === "recover") {
        assert.equal(await run(), "recovered");
        assert.equal(modelPosts, 1);
      } else {
        await assert.rejects(run, (error: unknown) => {
          if (
            [
              "repeat",
              "legacy-expiry",
              "dispatch-unknown",
              "single-attempt",
              "duplicate-attempt",
            ].includes(scenario)
          )
            assert.deepEqual(inspectWorkflowModelFailure(error)?.policy, {
              decision: "stop",
              kind: "other",
            });
          return true;
        });
        assert.equal(modelPosts, 0);
      }
      const reissued = scenario === "recover" || scenario === "repeat";
      assert.equal(tickets, reissued ? 2 : 1);
      assert.deepEqual(
        requests,
        reissued ? ["Bearer ticket-1", "Bearer ticket-2"] : ["Bearer ticket-1"],
      );
      assert.equal(
        events.filter((e) => e.type === "model_retry_scheduled").length,
        reissued || scenario === "cancel" ? 1 : 0,
      );
      if (!["dispatch-unknown", "duplicate-attempt", "unbound"].includes(scenario))
        assert.ok(
          !feedback.includes("Bearer ticket-1"),
          "no feedback may target a confirmed unsent attempt",
        );
      if (scenario === "repeat") assert.deepEqual(feedback, []);
      if (scenario === "recover") assert.deepEqual(feedback, ["Bearer ticket-2"]);
    });
  }
}
