import { createWorkspaceId } from "@lcode/contracts";
import assert from "node:assert/strict";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import type { TestContext } from "node:test";
import {
  ModelConfig,
  ModelConfigRules,
  ProviderConfigMap,
  ProviderConfigService,
  ProviderRegistryService,
  ProviderTemplateMap,
  parseProviderConfig,
  type ProviderConfigLayerSnapshot,
  type ProviderConfigObject,
} from "@lcode/provider";
import { createSqliteSessionStore } from "@lcode/adapters/storage";
import { createLCodeApp } from "../create-app.js";
import type { ProviderExecutionPolicy } from "@lcode/shared/provider-execution-policy";
export const syntheticSecret = "sk-global-fixture-0123456789abcdefghijklmnop";
import { wireReply } from "./global-policy-wire-response.js";
export interface MatrixProvider {
  id: string;
  config: ProviderConfigObject;
  capacity: number;
}
export async function inventory(): Promise<MatrixProvider[]> {
  const catalog = JSON.parse(
    await readFile(
      new URL("../../../../../../../config/provider/lcode-builtin.json", import.meta.url),
      "utf8",
    ),
  ).config.providerConfigRules;
  const source = await readFile(
    new URL(
      "../../../../../../../packages/services/src/domains/providers/model-provider/providerAccountStoreSchema.ts",
      import.meta.url,
    ),
    "utf8",
  );
  const block = source.match(/PROVIDER_AUTH_CHANNELS\s*=\s*\[([\s\S]+?)\]\.map/u)?.[1];
  assert.ok(block, "Host channel inventory must be readable");
  const channels = [...block.matchAll(/\["([^"]+)",/gu)].map((v) => v[1]!);
  assert.ok(channels.length > 0);
  const api = catalog.templateRules.map(
    (v: { templateId: string; config: ProviderConfigObject }) => ({
      id: `api:${v.templateId}`,
      config: {
        ...v.config,
        group: "standard-personal",
        access: { ...v.config.access, apiKey: "synthetic-auth-fixture" },
      },
      capacity: 1_000_000,
    }),
  );
  const accounts = catalog.providerRules.map(
    (v: { providerId: string; config: ProviderConfigObject }) => ({
      id: v.providerId,
      config: { ...v.config, access: { ...v.config.access, entitled: true } },
      capacity: 1_000_000,
    }),
  );
  const oauth = channels.map((id, index) => ({
    id: `oauth:${id}`,
    config: {
      group: "standard-personal",
      access: { type: "oauth-account", channelId: id },
      api: {
        type:
          id === "codex" || id === "chatgpt-api"
            ? "openai-responses"
            : id === "claude"
              ? "anthropic-messages"
              : "openai-chat-completions",
        baseUrl: "https://unused.invalid/v1",
      },
    },
    capacity: index % 2 ? 64000 : 1_000_000,
  }));
  const custom = (
    ["openai-chat-completions", "openai-responses", "anthropic-messages"] as const
  ).map((type) => ({
    id: `custom:${type}`,
    config: {
      group: "standard-personal",
      access: { type: "api-key", apiKey: "synthetic-auth-fixture" },
      api: { type, baseUrl: "https://unused.invalid/v1" },
    },
    capacity: 64000,
  }));
  return [...api, ...accounts, ...oauth, ...custom] as MatrixProvider[];
}
export async function matrixFixture(
  t: TestContext,
  streaming: "on" | "off" = "off",
  tools: string[] = [],
  extraModel?: {
    providerId: string;
    modelId: string;
    config: ModelConfig;
    maxAcceptedOutputTokens: number;
    reportExactOutputLimit?: boolean;
    outputTokenField?: "max_tokens" | "max_output_tokens" | "max_completion_tokens";
  },
) {
  const dir = await mkdtemp(join(tmpdir(), "lcode-global-wire-")),
    providers = await inventory();
  const requests: {
    providerId: string;
    body: string;
    authorization: string | undefined;
    apiKey: string | undefined;
  }[] = [];
  let replyOverride:
    | ((
        protocol: import("./global-policy-wire-response.js").Protocol,
        text: string,
        streaming: boolean,
      ) => ReturnType<typeof wireReply>)
    | undefined;
  const server = createServer(async (req, res) => {
    try {
      const bytes: Buffer[] = [];
      for await (const part of req) bytes.push(Buffer.from(part));
      const body = Buffer.concat(bytes).toString("utf8"),
        json = JSON.parse(body);
      const id = decodeURIComponent(req.url!.split("/")[1]!);
      const provider = providers.find((p) => p.id === id);
      assert.ok(provider);
      requests.push({
        providerId: id,
        body,
        authorization: req.headers.authorization,
        apiKey: req.headers["x-api-key"] as string | undefined,
      });
      // 现场报错发生在网关校验出站预算时，夹具也在写入任何 SSE 之前返回 400。
      const outputTokenField = extraModel?.outputTokenField ?? "max_completion_tokens";
      if (
        extraModel?.providerId === id &&
        json.model === extraModel.modelId &&
        json[outputTokenField] > extraModel.maxAcceptedOutputTokens
      ) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ...(req.url!.endsWith("/messages") ? { type: "error" } : {}),
            error: {
              type: "invalid_request_error",
              ...(extraModel.reportExactOutputLimit ? { code: "invalid_max_tokens" } : {}),
              message: extraModel.reportExactOutputLimit
                ? `${outputTokenField} must be at most ${extraModel.maxAcceptedOutputTokens} for this model.`
                : `${outputTokenField} is outside the allowed range`,
            },
          }),
        );
        return;
      }
      const text = body.match(/\{\{LCODE_[A-Z]+_[a-f0-9]{32}\}\}/u)?.[0] ?? syntheticSecret;
      const protocol = req.url!.endsWith("/responses")
        ? "openai-responses"
        : req.url!.endsWith("/messages")
          ? "anthropic-messages"
          : "openai-chat-completions";
      const reply = (replyOverride ?? wireReply)(protocol, text, json.stream === true);
      res.writeHead(200, { "content-type": reply.type });
      res.end(reply.body);
    } catch {
      res.writeHead(500);
      res.end('{"error":{"message":"fixture route failure"}}');
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  const model = ModelConfig.fromData({
    enabled: true,
    properties: {
      requiresMfjsToolSchema: false,
      contextWindow: 1_000_000,
      inputFormat: {
        supportsText: true,
        supportsImage: false,
        supportsAudio: false,
        supportsVideo: false,
        supportsPdf: false,
      },
      outputFormat: { supportsText: true },
      supportsToolCall: true,
      supportsJsonSchemaOutput: false,
      supportsNativeWebSearch: false,
      supportsMidConversationSystem: true,
    },
    optionSpecs: {
      reasoningLevel: { values: ["off"], map: "{}" },
      maxOutputTokens: { max: 1024, map: "{}" },
    },
  });
  const builtin: ProviderConfigLayerSnapshot = {
    revision: "fixture",
    providers: new ProviderConfigMap(
      providers.map((p) => ({
        providerId: p.id,
        enabled: true,
        config: parseProviderConfig({
          ...p.config,
          api: { ...p.config.api, baseUrl: `${base}/${encodeURIComponent(p.id)}/v1` },
          builtinModelIds: [
            "fixture",
            ...(extraModel?.providerId === p.id ? [extraModel.modelId] : []),
          ],
        }),
      })),
    ),
    providerTemplates: ProviderTemplateMap.empty(),
    models: new ModelConfigRules([
      { type: "model", modelMatch: ".*", config: model },
      ...providers.map((p) => ({
        type: "provider-model" as const,
        providerId: p.id,
        modelId: "fixture",
        config: ModelConfig.fromData({ properties: { contextWindow: p.capacity } }),
      })),
      ...(extraModel
        ? [
            {
              type: "provider-model" as const,
              providerId: extraModel.providerId,
              modelId: extraModel.modelId,
              config: extraModel.config,
            },
          ]
        : []),
    ]),
  };
  const configs = new ProviderConfigService({
    lcodeBuiltinSource: { read: async () => builtin, onDidChange: () => () => {} },
    personalRepository: {
      read: async () => ({
        revision: "personal",
        providers: ProviderConfigMap.empty(),
        models: ModelConfigRules.empty(),
      }),
      onDidChange: () => () => {},
      update: async () => {
        throw Error("per-provider policy writes forbidden");
      },
    },
  });
  const registry = new ProviderRegistryService({
    configSource: configs,
    accountSource: {
      read: async () => ({
        revision: "account",
        basedOnLCodeBuiltinRevision: "fixture",
        providers: ProviderConfigMap.empty(),
        states: Object.fromEntries(
          providers.map((p) => [
            p.id,
            { availability: "available" as const, entitled: true, current: true },
          ]),
        ),
      }),
      onDidChange: () => () => {},
    },
  });
  await registry.start();
  const store = createSqliteSessionStore({ dbPath: join(dir, "session.db") });
  const userConfigPath = join(dir, "config.json");
  await writeFile(
    userConfigPath,
    JSON.stringify({
      storage: { dir: join(dir, "data") },
      plugins: {
        enabledPlugins: {
          "browser-use@lcode-plugins-official": false,
          "computer-use@lcode-plugins-official": false,
          "node-repl-host@lcode-plugins-official": false,
        },
      },
    }),
  );
  let preferences = {
    privacyProtectionEnabled: true,
    policy: {
      context: { mode: "custom", targetTokens: 192000, background: false, native: "generic" },
      privacy: { secrets: true },
    } as ProviderExecutionPolicy,
  };
  let authProtocol: import("./global-policy-wire-response.js").Protocol | undefined;
  let app: Awaited<ReturnType<typeof createLCodeApp>> | undefined;
  t.after(async () => {
    await app?.close?.();
    registry.dispose();
    configs.dispose();
    store.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const target = resolve(dir);
    assert.ok(target.startsWith(resolve(tmpdir()) + sep) && target.includes("lcode-global-wire-"));
    await rm(target, { recursive: true, force: true });
  });
  app = await createLCodeApp({
    env: { LCODE_RUNTIME_ENV: "test", LCODE_TELEMETRY_ENABLED: "false" },
    userConfigPath,
    providerRegistry: registry,
    sessionStore: store,
    runtimeConfig: {
      workingDirectory: dir,
      workspaceIdentity: createWorkspaceId("global-policy-fixture"),
      modelSelection: {
        providerId: providers[0]!.id,
        modelId: "fixture",
        options: { reasoningLevel: "off" },
      },
      modelStreaming: streaming,
      toolAllowlist: tools,
      memory: { enabled: false },
      mcp: { enabled: false },
      subagents: { enabled: false },
      titleGeneration: { enabled: false },
    },
    resolveProviderExecutionPolicy: async () => preferences,
    providerRuntimeHeadersPort: {
      shouldRefreshBeforeModelRequest: () => true,
      refreshBeforeModelRequest: async (input) => ({
        headersApplied: true,
        requestAuth: {
          apiKey: "synthetic-auth-fixture",
          baseURL: `${base}/${encodeURIComponent(input.providerId)}/v1`,
          ...(authProtocol ? { protocol: authProtocol } : {}),
        },
      }),
    },
    loggerFactory: {
      createLogger() {
        const logger = {
          debug() {},
          info() {},
          warn() {},
          error() {},
          child() {
            return logger;
          },
          withContext() {
            return logger;
          },
        };
        return logger;
      },
    } as never,
  });
  return {
    app,
    dir,
    providers,
    requests,
    store,
    setReply: (reply: typeof replyOverride) => {
      replyOverride = reply;
    },
    setAuthProtocol: (protocol: typeof authProtocol) => {
      authProtocol = protocol;
    },
    setPreferences: (next: typeof preferences) => {
      preferences = next;
    },
  };
}
