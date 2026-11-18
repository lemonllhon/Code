import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderAccounts, getProviderAccountBackupPort } from "./providerAccounts.js";
import { PROVIDER_AUTH_CHANNELS, type StoredAccount } from "./providerAccountStoreSchema.js";
import { createProviderAccountsSource } from "./providerAccountsSource.js";
import {
  createAccountProviderConfigSnapshot,
  ProviderConfigMap,
  ModelConfigRules,
  ModelConfig,
  ProviderConfigResolver,
  parseProviderConfig,
} from "@lcode/provider";

const storeKey = "model-provider-oauth-accounts-v1";
const account = (channelId: string, number: number): StoredAccount => ({
  connectionId: `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`,
  channelId,
  displayName: "Fixture",
  enabled: true,
  generation: 1,
  grant: { type: "oauth", access: "fixture-only", refresh: "fixture-only" },
  models: [
    {
      id: "fixture-model",
      name: "Fixture",
      protocol: "anthropic-messages",
      baseURL: "https://fixture.invalid/v1",
    },
  ],
});

test("retired Antigravity is absent from the production channel registry", () => {
  assert.equal(
    PROVIDER_AUTH_CHANNELS.some((channel) => channel.id === "antigravity"),
    false,
  );
  assert.ok(PROVIDER_AUTH_CHANNELS.some((channel) => channel.id === "gemini"));
  assert.ok(PROVIDER_AUTH_CHANNELS.some((channel) => channel.id === "antigravity-cli"));
});

test("legacy encrypted account cannot refresh, route or reappear after backup restore", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "retired-provider-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const legacy = account("antigravity", 1),
    gemini = account("gemini", 2),
    agy = account("agy-cli", 3);
  const initial = [legacy, gemini, agy];
  const values = new Map([[storeKey, JSON.stringify({ version: 1, accounts: initial })]]);
  const calls: string[] = [];
  const service = new ProviderAccounts({
    lockPath: join(folder, "accounts"),
    credentials: {
      load: async (key) => values.get(key) ?? null,
      save: async (key, value) => {
        values.set(key, value);
      },
      delete: async (key) => {
        values.delete(key);
      },
    },
    factory: async (channel) => {
      calls.push(channel);
      assert.notEqual(channel, "antigravity", "retired channel must never construct a driver");
      return {
        methods: async () => [],
        authorize: async () => {
          throw new Error("fixture");
        },
        models: async () => [],
        fetch: async () => {
          throw new Error("unexpected dispatch");
        },
      };
    },
  });
  t.after(() => service.dispose());
  const view = await service.getView();
  assert.deepEqual(
    view.accounts.map((a) => a.channelId),
    ["gemini", "antigravity-cli"],
  );
  assert.equal(calls.includes("antigravity"), false);
  await assert.rejects(
    service.startAuthorization({ channelId: "antigravity", methodId: "browser" }),
  );
  await assert.rejects(service.refreshModels(legacy.connectionId));
  assert.equal((await service.getQuota(legacy.connectionId)).status, "removed");
  await assert.rejects(
    service.resolveRequestAuth(
      "antigravity",
      "fixture-model",
      "anthropic-messages",
      "fixture-session",
      {
        capability: "single-attempt-routing-v1",
        workspaceKey: "fixture-workspace",
        sessionId: "fixture-session",
        attemptId: "retired-request",
      },
    ),
    /No authorized account/,
  );
  const backup = getProviderAccountBackupPort(service);
  assert.deepEqual(
    (await backup.readBackupTransactionAccounts()).find((a) => a.channelId === "antigravity"),
    legacy,
  );
  assert.equal(
    (await backup.exportBackupAccounts()).some((a) => a.channelId === "antigravity"),
    false,
  );
  await service.setAccountEnabled(gemini.connectionId, false);
  const stored = JSON.parse(values.get(storeKey)!) as { accounts: StoredAccount[] };
  assert.deepEqual(
    stored.accounts.find((a) => a.channelId === "antigravity"),
    legacy,
  );
  await backup.replaceBackupAccounts(initial);
  assert.deepEqual(
    (await service.getView()).accounts.map((a) => a.channelId),
    ["gemini", "antigravity-cli"],
  );
  assert.equal(calls.includes("antigravity"), false);
});

test("OAuth source drops a cached retired channel without removing a custom API provider", async () => {
  const base = {
    ...createAccountProviderConfigSnapshot(
      "fixture",
      new ProviderConfigMap([
        {
          providerId: "oauth:antigravity",
          config: parseProviderConfig({
            access: { type: "oauth-account", channelId: "antigravity" },
          }),
        },
        {
          providerId: "legacy-alias",
          config: parseProviderConfig({
            access: { type: "oauth-account", channelId: "antigravity" },
          }),
        },
        {
          providerId: "custom",
          config: parseProviderConfig({ access: { type: "api-key", apiKey: "fixture" } }),
        },
      ]),
    ),
    modelRules: new ModelConfigRules(
      ["oauth:antigravity", "legacy-alias", "custom"].map((providerId) => ({
        type: "provider-model" as const,
        providerId,
        modelId: "fixture",
        config: ModelConfig.empty(),
      })),
    ),
  };
  const source = createProviderAccountsSource(
    { read: async () => base, onDidChange: () => () => {} },
    {
      readAccounts: async () => [],
      channelName: (id) => id,
      onDidChange: () => ({ dispose() {} }),
    },
  );
  const view = await source.read();
  assert.equal(view.providers.get("oauth:antigravity"), undefined);
  assert.equal(view.providers.get("legacy-alias"), undefined);
  assert.deepEqual(
    view.modelRules?.rules().map((rule) => ("providerId" in rule ? rule.providerId : undefined)),
    ["custom"],
  );
  assert.ok(view.providers.get("custom"));
});

test("a custom API provider with the legacy ID is preserved", async () => {
  const base = createAccountProviderConfigSnapshot(
    "fixture",
    new ProviderConfigMap([
      {
        providerId: "oauth:antigravity",
        config: parseProviderConfig({ access: { type: "api-key", apiKey: "fixture" } }),
      },
    ]),
  );
  const source = createProviderAccountsSource(
    { read: async () => base, onDidChange: () => () => {} },
    {
      readAccounts: async () => [],
      channelName: (id) => id,
      onDidChange: () => ({ dispose() {} }),
    },
  );
  assert.equal((await source.read()).providers.get("oauth:antigravity")?.access?.type, "api-key");
});

test("personal OAuth overrides cannot republish the retired channel in settings or Registry", () => {
  const config = (access: unknown) =>
    parseProviderConfig({
      access,
      api: { type: "anthropic-messages", baseUrl: "https://fixture.invalid/v1" },
      personalModelIds: ["fixture"],
    });
  const input = {
    lcodeBuiltinProviders: ProviderConfigMap.empty(),
    accountProviders: ProviderConfigMap.empty(),
    personalProviders: new ProviderConfigMap([
      {
        providerId: "legacy-alias",
        config: config({ type: "oauth-account", channelId: "antigravity" }),
      },
      { providerId: "oauth:antigravity", config: config({ type: "api-key", apiKey: "fixture" }) },
    ]),
    lcodeBuiltinModelRules: ModelConfigRules.empty(),
    personalModels: ModelConfigRules.empty(),
    personalProviderOrder: ["legacy-alias", "oauth:antigravity"],
  };
  const result = new ProviderConfigResolver().resolve(input);
  assert.equal(result.effectiveProviders.has("legacy-alias"), false);
  assert.equal(
    result.resolvedProviders.some((p) => p.providerId === "legacy-alias"),
    false,
  );
  assert.equal(
    result.registryProviders.some((p) => p.providerId === "legacy-alias"),
    false,
  );
  assert.equal(result.effectiveProviders.get("oauth:antigravity")?.access?.type, "api-key");
});
