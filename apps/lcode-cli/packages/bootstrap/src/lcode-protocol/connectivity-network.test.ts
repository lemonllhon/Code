import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { PassThrough } from "node:stream";
import test from "node:test";
import { AiSdkModelAdapter } from "@lcode/adapters/model";
import { createRootTraceContext, type ModelSelection } from "@lcode/contracts";
import { AgentRuntime } from "@lcode/core";
import {
  ModelConfig,
  ModelConfigRules,
  ProviderConfigMap,
  ProviderRegistryService,
  ProviderTemplateMap,
  parseProviderConfig,
  type ProviderConfigSnapshot,
} from "@lcode/provider";
import { lcodeProtocolMethods, type ModelConnectivityResult } from "@lcode/shared";
import { ApiProviderModelRuntime } from "../app/provider-registry-model-runtime.js";
import { createSessionFacade } from "../app/session-facade.js";
import type { LCodeApp } from "../app/types.js";
import { LCodeProtocolNdjsonConnection } from "./transport.js";
import { testProviderModelConnectivity } from "./workspace-model-runtime.js";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const lowReasoningModel = "future-model";
const configuredLegacyModel = "published";
const unregisteredLegacyModel = "provider/preview-model:v2";
const legacyReasoningModels = [configuredLegacyModel, unregisteredLegacyModel];
const reasoningRequiredIds = [lowReasoningModel, ...legacyReasoningModels];
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
type OpenAIProbeApi = "openai-chat-completions" | "openai-responses";

function sendProbeReply(response: ServerResponse, api: OpenAIProbeApi, model: unknown) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  if (api === "openai-responses") {
    const item = { type: "message", id: "msg_fixture", role: "assistant", content: [] };
    const responseBody = {
      id: "resp_fixture",
      created_at: 1,
      model,
      status: "completed",
      output: [{ ...item, content: [{ type: "output_text", text: "x", annotations: [] }] }],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    };
    const events = [
      {
        type: "response.created",
        response: { ...responseBody, status: "in_progress", output: [] },
      },
      { type: "response.output_item.added", output_index: 0, item },
      {
        type: "response.output_text.delta",
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        delta: "x",
      },
      { type: "response.output_item.done", output_index: 0, item: responseBody.output[0] },
      { type: "response.completed", response: responseBody },
    ];
    response.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
    return;
  }
  const chunk = { id: "fixture", object: "chat.completion.chunk", created: 1, model };
  response.end(
    `data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: { role: "assistant", content: "x" }, finish_reason: null }] })}\n\n` +
      `data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n` +
      "data: [DONE]\n\n",
  );
}

async function verifyConnectivityNetwork(api: OpenAIProbeApi) {
  const useResponses = api === "openai-responses";
  const reasoningParam = useResponses ? "reasoning.effort" : "reasoning_effort";
  const outputParam = useResponses ? "max_output_tokens" : "max_tokens";
  const reasoningEffort = (body: Record<string, unknown>) =>
    useResponses
      ? (body.reasoning as { effort?: string } | undefined)?.effort
      : body.reasoning_effort;
  const reasoningMap = (effort: string) =>
    useResponses ? `{"reasoning": {"effort": ${effort}}}` : `{"reasoning_effort": ${effort}}`;
  const modelConfig = ModelConfig.fromData({
    enabled: true,
    properties: {
      requiresMfjsToolSchema: false,
      contextWindow: 8192,
      inputFormat: {
        supportsText: true,
        supportsImage: false,
        supportsVideo: false,
        supportsAudio: false,
        supportsPdf: false,
      },
      outputFormat: { supportsText: true },
      supportsToolCall: true,
      supportsJsonSchemaOutput: false,
      supportsNativeWebSearch: false,
      supportsMidConversationSystem: true,
    },
    optionSpecs: {
      reasoningLevel: {
        values: ["disabled", "low", "high"],
        map: reasoningMap('reasoningLevel == "disabled" ? "none" : reasoningLevel'),
      },
      maxOutputTokens: { max: 1024, map: `{"${outputParam}": maxOutputTokens}` },
      speed: { values: ["normal", "fast"], map: '{"service_tier": speed}' },
    },
  });

  const legacyReasoningConfig = ModelConfig.fromData({
    optionSpecs: {
      reasoningLevel: {
        values: ["disabled", "enabled"],
        map: reasoningMap('reasoningLevel == "disabled" ? "none" : "high"'),
      },
    },
  });

  const enteredFour = deferred();
  const release = deferred();
  const allResponses = deferred();
  let httpFailure: { status: number; code?: string } | undefined;
  const calls: Array<{
    body: Record<string, unknown>;
    headers: IncomingHttpHeaders;
    response: ServerResponse;
  }> = [];
  const network = createServer((request, response) => {
    void (async () => {
      assert.equal(
        request.url,
        `http://provider.fixture.invalid/v1/${useResponses ? "responses" : "chat/completions"}`,
      );
      assert.equal(
        request.headers["proxy-authorization"],
        `Basic ${Buffer.from("fixture:password").toString("base64")}`,
      );
      const chunks: Buffer[] = [];
      for await (const chunk of request)
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
      calls.push({ body, headers: request.headers, response });
      if (calls.length === 4) enteredFour.resolve();
      await release.promise;
      if (reasoningRequiredIds.includes(String(body.model)) && reasoningEffort(body) === "none") {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            error: {
              message: `Unsupported value: 'none' is not supported with the '${body.model}' model. Supported values are: 'low', 'medium', 'high', 'xhigh', and 'max'.`,
              type: "invalid_request_error",
              code: "unsupported_value",
              param: body.model === lowReasoningModel ? reasoningParam : null,
            },
          }),
        );
        return;
      }
      if (httpFailure) {
        response.writeHead(httpFailure.status, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            error: {
              message: "fixture upstream rejection",
              type: "invalid_request_error",
              code: httpFailure.code ?? null,
            },
          }),
        );
        return;
      }
      sendProbeReply(response, api, body.model);
    })().catch((error: unknown) =>
      response.destroy(error instanceof Error ? error : new Error(String(error))),
    );
  });
  network.listen(0, "127.0.0.1");
  await once(network, "listening");
  const address = network.address();
  assert.ok(address && typeof address !== "string");
  let reads = 0;
  const config: ProviderConfigSnapshot = {
    revision: "config",
    lcodeBuiltinRevision: "builtin",
    personalRevision: "personal",
    proxyProfiles: [
      {
        id: "fixture-proxy",
        name: "Fixture authenticated proxy",
        httpProxy: `http://fixture:password@127.0.0.1:${address.port}`,
      },
    ],
    lcodeBuiltinProviders: ProviderConfigMap.empty(),
    lcodeBuiltinProviderTemplates: ProviderTemplateMap.empty(),
    personalProviders: new ProviderConfigMap([
      [
        "custom",
        parseProviderConfig({
          group: "standard-personal",
          access: {
            type: "api-key",
            apiKeys: Array.from({ length: 4 }, (_, index) => ({
              id: "key" + index,
              apiKey: "fixture-key" + index,
              enabled: true,
            })),
          },
          api: {
            type: api,
            baseUrl: "http://provider.fixture.invalid/v1",
            headers: {
              "x-fixture": "frozen-header",
              "User-Agent": "fixture-client/1.0",
              Authorization: "Bearer unused-fixture-value",
            },
          },
          network: { mode: "profile", profileId: "fixture-proxy" },
          personalModelIds: ["disabled", configuredLegacyModel],
          builtinModelIds: ["deleted"],
          excludedModelIds: ["deleted"],
        }),
      ],
    ]),
    lcodeBuiltinModelRules: new ModelConfigRules([
      { type: "model", modelMatch: ".*", config: modelConfig },
      ...legacyReasoningModels.map((modelId) => ({
        type: "provider-model" as const,
        providerId: "custom",
        modelId,
        config: legacyReasoningConfig,
      })),
    ]),
    personalModels: new ModelConfigRules([
      {
        type: "provider-model",
        providerId: "custom",
        modelId: "disabled",
        config: ModelConfig.fromData({ enabled: false }),
      },
    ]),
    personalSaveGenerations: { custom: "saved-once" },
  };
  const registry = new ProviderRegistryService({
    configSource: {
      read: async () => {
        reads += 1;
        return config;
      },
      onDidChange: () => () => undefined,
    },
    accountSource: {
      read: async () => ({
        revision: "account",
        basedOnLCodeBuiltinRevision: "builtin",
        providers: ProviderConfigMap.empty(),
      }),
      onDidChange: () => () => undefined,
    },
  });
  await registry.start();
  const modelRuntime = new ApiProviderModelRuntime({
    registry,
    modelAdapter: new AiSdkModelAdapter({ env: {}, retry: { maxAttempts: 1 } }),
  });
  modelRuntime.start();
  const selected: ModelSelection = {
    providerId: "custom",
    modelId: configuredLegacyModel,
    options: { reasoningLevel: "enabled", speed: "fast" },
  };
  const traceContext = createRootTraceContext();
  let accountRefreshes = 0;
  let closeCount = 0;
  const runtimeConfig = { modelSelection: selected };
  const runtime = {
    config: runtimeConfig,
    modelFactory: modelRuntime.modelFactory,
    rootTraceContext: traceContext,
    createModelStatusSink: () => undefined,
    testModelConnectivity: AgentRuntime.prototype.testModelConnectivity,
    getSessionModelSelection: () => selected,
    providerRuntimeHeadersPort: {
      shouldRefreshBeforeModelRequest: () => true,
      refreshBeforeModelRequest: async () => {
        accountRefreshes += 1;
        throw new Error("API key model must not refresh account headers");
      },
    },
  } as unknown as AgentRuntime;
  const facade = createSessionFacade({
    configResult: { config: { ui: { locale: "en-US", theme: "system" } } } as never,
    configuredMcpServers: {},
    executionPort: {} as never,
    logger: {} as never,
    loggerFactory: {} as never,
    ownsExecutionPort: false,
    ownsMcpPort: false,
    ownsSessionStore: false,
    prepareResume: async () => undefined,
    prepareUserExecutionBoundary: async () => undefined,
    projectID: "fixture-project" as never,
    providerRegistry: registry,
    temporaryModelFactory: modelRuntime.temporaryModelFactory,
    resolveUiLocale: () => "en-US",
    runtime,
    sessionId: "fixture-session" as never,
    sessionStore: {} as never,
    traceContext,
    untrustedProjectMcpServers: new Set(),
    workingDirectory: "/workspace",
  });
  const workspace = { workspacePath: "/workspace", workspaceKey: "/workspace" };
  const app = {
    ...facade,
    runtime,
    close: async () => {
      closeCount += 1;
    },
  } as LCodeApp;
  const context = {
    sessions: new Map([["fixture-session", { workspace, app }]]),
    deps: {
      refreshProviderRegistry: async () => {
        await registry.refresh("connectivity");
      },
      createLCodeApp: () => {
        throw new Error("active session should be reused");
      },
    },
  } as unknown as LCodeProtocolAgentServerContext;
  const input = new PassThrough();
  const output = new PassThrough();
  const controller = new AbortController();
  const responses: Array<{ id: string; result?: unknown; error?: unknown }> = [];
  const failureResponses = new Map<string, (result: ModelConnectivityResult) => void>();
  output.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString().trim().split("\n")) {
      const message = JSON.parse(line) as {
        id: string;
        result?: ModelConnectivityResult;
        error?: unknown;
      };
      responses.push(message);
      if (message.result) failureResponses.get(message.id)?.(message.result);
    }
    if (responses.length === 5) allResponses.resolve();
  });
  const connection = new LCodeProtocolNdjsonConnection({
    input,
    output,
    signal: controller.signal,
    handleMessage: async (message) => {
      if (!("method" in message) || !("id" in message)) return;
      if (message.method !== lcodeProtocolMethods.providerTestModelConnectivity)
        return { id: message.id, result: {} };
      try {
        return {
          id: message.id,
          result: await testProviderModelConnectivity(context, message.params),
        };
      } catch (error) {
        return { id: message.id, error: { code: -32000, message: String(error) } };
      }
    },
  });
  connection.start();
  const snapshot = registry.getSnapshot();
  try {
    input.write(
      ["unregistered", "disabled", "deleted", "another"]
        .map((modelId) =>
          JSON.stringify({
            id: modelId,
            method: lcodeProtocolMethods.providerTestModelConnectivity,
            params: {
              workspace,
              selection: { providerId: "custom", modelId },
              mode: "temporary",
            },
          }),
        )
        .join("\n") + "\n",
    );
    await enteredFour.promise;
    assert.equal(
      responses.length,
      0,
      "all four physical HTTP requests started before any probe finishes",
    );
    input.write(
      JSON.stringify({
        id: "ordinary",
        method: lcodeProtocolMethods.workspaceUpdateModelIoPreferences,
        params: {},
      }) + "\n",
    );
    await tick();
    assert.deepEqual(
      responses.map(({ id }) => id),
      ["ordinary"],
    );
    assert.equal(calls.length, 4);
    assert.deepEqual(calls.map(({ body }) => body.model).sort(), [
      "another",
      "deleted",
      "disabled",
      "unregistered",
    ]);
    for (const { body, headers } of calls) {
      assert.match(headers.authorization!, /^Bearer fixture-key[0-3]$/u);
      assert.equal(headers["x-fixture"], "frozen-header");
      assert.equal(headers["user-agent"], "fixture-client/1.0");
      assert.equal(body[outputParam], modelConfig.optionSpecs?.maxOutputTokens?.max);
      assert.equal(reasoningEffort(body), "none");
      assert.equal(body.service_tier, "normal");
      assert.equal(body.stream, true);
      assert.equal(body.tools, undefined);
      if (useResponses) {
        assert.deepEqual(body.input, [
          { type: "message", role: "system", content: "You are LCode connectivity probe." },
          { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
        ]);
      } else {
        assert.deepEqual(body.messages, [
          { role: "system", content: "You are LCode connectivity probe." },
          { role: "user", content: "hi" },
        ]);
      }
    }
    release.resolve();
    await allResponses.promise;
    assert.equal(responses.filter(({ error }) => error).length, 0);
    for (const response of responses.filter(({ id }) => id !== "ordinary"))
      assert.deepEqual(response.result, { success: true });
    assert.equal(runtime.getSessionModelSelection(), selected);
    assert.equal(runtimeConfig.modelSelection, selected);
    assert.equal(registry.getSnapshot(), snapshot);
    assert.equal(registry.getModel("custom", "disabled"), undefined);
    assert.equal(registry.getModel("custom", "deleted"), undefined);
    assert.equal(accountRefreshes, 0);
    assert.equal(closeCount, 0);
    assert.ok(reads >= 2, "workspace handler refreshes authoritative provider facts");
    for (const { modelId, mode, effort } of [
      { modelId: configuredLegacyModel, mode: undefined, effort: "high" },
      { modelId: configuredLegacyModel, mode: "temporary", effort: "high" },
      { modelId: lowReasoningModel, mode: "temporary", effort: "low" },
      { modelId: unregisteredLegacyModel, mode: "temporary", effort: "high" },
    ] as const) {
      const before: number = calls.length;
      const result = await testProviderModelConnectivity(context, {
        workspace,
        selection: { providerId: "custom", modelId },
        mode,
      });
      assert.deepEqual(result, { success: true });
      assert.deepEqual(
        calls.slice(before).map(({ body }) => [body.model, reasoningEffort(body)]),
        [
          [modelId, "none"],
          [modelId, effort],
        ],
      );
    }
    for (const modelId of [lowReasoningModel, unregisteredLegacyModel])
      assert.equal(registry.getModel("custom", modelId), undefined);
    // 同步的兼容档位只存在于当前探测；正式会话仍按用户选择发 high。
    const conversationModel = modelRuntime.modelFactory({ selection: selected });
    const conversation = conversationModel.streamText({
      messages: [{ role: "user", content: "hello" }],
      options: { maxOutputTokens: 128 },
    });
    let reply = "";
    for await (const event of conversation) {
      if (event.type === "text_delta") reply += event.text;
      if (event.type === "error") throw event.error;
    }
    assert.equal(reply, "x");
    assert.equal(calls.at(-1)?.body.model, selected.modelId);
    assert.equal(reasoningEffort(calls.at(-1)!.body), "high");
    assert.equal(registry.getSnapshot(), snapshot);
    const failures = [
      { status: 404, code: "model_not_found", expected: "model-not-found" },
      { status: 400, code: "invalid_model", expected: "model-not-found" },
      { status: 404 },
      { status: 401, code: "model_not_found" },
      { status: 403, code: "model_not_found" },
      { status: 429, code: "model_not_found" },
      { status: 500, code: "model_not_found" },
    ];
    for (const [index, failure] of failures.entries()) {
      httpFailure = failure;
      const id = `http-failure-${index}`;
      const resultPromise = new Promise<ModelConnectivityResult>((resolve) =>
        failureResponses.set(id, resolve),
      );
      input.write(
        JSON.stringify({
          id,
          method: lcodeProtocolMethods.providerTestModelConnectivity,
          params: {
            workspace,
            selection: { providerId: "custom", modelId: id },
            mode: "temporary",
          },
        }) + "\n",
      );
      const result = await resultPromise;
      failureResponses.delete(id);
      assert.equal(result.success, false);
      if (result.success) throw new Error("expected failed HTTP probe");
      assert.equal(
        result.error.code,
        failure.expected,
        `HTTP ${failure.status}/${failure.code ?? "unknown"}`,
      );
      assert.equal(registry.getSnapshot(), snapshot);
      assert.equal(runtime.getSessionModelSelection(), selected);
    }
  } finally {
    release.resolve();
    controller.abort();
    await connection.waitForClose();
    input.destroy();
    output.destroy();
    modelRuntime.dispose();
    registry.dispose();
    network.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      network.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

for (const api of ["openai-chat-completions", "openai-responses"] as const) {
  test(
    `${api}: NDJSON probes use a proxy profile, handle four streams and retry legacy reasoning without changing the session`,
    { timeout: 15_000 },
    () => verifyConnectivityNetwork(api),
  );
}
