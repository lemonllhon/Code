import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderAccounts, getProviderAccountBackupPort } from "./providerAccounts.js";
import { accountSchema, PROVIDER_AUTH_CHANNELS } from "./providerAccountStoreSchema.js";
import { createProviderAccountsSource } from "./providerAccountsSource.js";
import {
  createAccountProviderConfigSnapshot,
  ProviderConfigMap,
  ModelConfigRules,
  ModelConfig,
  parseProviderConfig,
  ProviderConfigResolver,
} from "@lcode/provider";

const legacy = {
  connectionId: "00000000-0000-4000-8000-000000000001",
  channelId: "agy-cli",
  displayName: "Fixture",
  enabled: true,
  generation: 7,
  routingEpoch: 3,
  grant: { type: "oauth", access: "fixture-only" },
  models: [
    {
      id: "fixture",
      name: "Fixture",
      protocol: "anthropic-messages",
      baseURL: "https://fixture.invalid/v1",
      routingPortability: "provider-session-bound",
    },
  ],
};

test("CLI account rename preserves credentials and binding identity, excluding retired HTTP", () => {
  assert.deepEqual(accountSchema.parse(legacy), { ...legacy, channelId: "antigravity-cli" });
  assert.equal(
    accountSchema.parse({ ...legacy, channelId: "antigravity" }).channelId,
    "antigravity",
  );
  assert.equal(PROVIDER_AUTH_CHANNELS.filter((c) => c.id === "antigravity-cli").length, 1);
  assert.equal(
    PROVIDER_AUTH_CHANNELS.some((c) => c.id === "agy-cli"),
    false,
  );
});

test("old and new channel requests share stored account, authorization and session binding owner", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "cli-channel-rename-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  let stored = JSON.stringify({ version: 1, accounts: [legacy] });
  const driverChannels: string[] = [],
    policyChannels: string[] = [];
  const service = new ProviderAccounts({
    channels: PROVIDER_AUTH_CHANNELS.filter((channel) => channel.id === "antigravity-cli"),
    lockPath: join(folder, "accounts"),
    credentials: {
      load: async () => stored,
      save: async (_key, value) => {
        stored = value;
      },
      delete: async () => {},
    },
    readRouting: async (channel) => {
      policyChannels.push(channel);
      return { version: 1, strategy: "reliable-first" };
    },
    factory: async (channel) => {
      driverChannels.push(channel);
      return {
        routingSingleAttempt: true,
        methods: async () => [{ id: "local", label: "Fixture", type: "oauth" }],
        authorize: async () => ({
          method: "code",
          instructions: "Fixture",
          complete: async () => ({ ...legacy.grant, type: "oauth" }),
        }),
        models: async () => accountSchema.parse(legacy).models,
        fetch: async () => new Response("fixture", { headers: { "content-type": "text/plain" } }),
      };
    },
  });
  t.after(() => service.dispose());
  const before = await service.readAccounts();
  assert.equal(before[0]?.channelId, "antigravity-cli");
  const backup = getProviderAccountBackupPort(service);
  assert.deepEqual((await backup.readBackupTransactionAccounts())[0], {
    ...legacy,
    channelId: "antigravity-cli",
  });
  for (const [index, channel] of ["agy-cli", "antigravity-cli"].entries()) {
    const auth = await service.resolveRequestAuth(
      channel,
      "fixture",
      "anthropic-messages",
      "same-session",
      {
        capability: "single-attempt-routing-v1",
        workspaceKey: "fixture",
        sessionId: "same-session",
        attemptId: `rename-${index}`,
      },
    );
    const response = await fetch(`${auth.baseURL}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture", messages: [] }),
    });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "fixture");
  }
  const attempt = await service.startAuthorization({ channelId: "agy-cli", methodId: "local" });
  assert.equal(attempt.channelId, "antigravity-cli");
  assert.equal(attempt.status, "pending");
  assert.equal(
    (await service.completeAuthorization(attempt.attemptId, "fixture")).status,
    "completed",
  );
  assert.equal((await service.readAccounts()).length, 1);
  const afterAuthorization = (await backup.readBackupTransactionAccounts())[0]!;
  assert.equal(afterAuthorization.connectionId, legacy.connectionId);
  assert.equal(afterAuthorization.generation, legacy.generation);
  assert.equal(afterAuthorization.routingEpoch, legacy.routingEpoch);
  await backup.replaceBackupAccounts([{ ...afterAuthorization, channelId: "agy-cli" }]);
  assert.deepEqual((await backup.readBackupTransactionAccounts())[0], afterAuthorization);
  assert.ok(driverChannels.length > 0);
  assert.deepEqual([...new Set(driverChannels)], ["antigravity-cli"]);
  assert.deepEqual([...new Set(policyChannels)], ["antigravity-cli"]);
  assert.equal(service.channelName("agy-cli"), "Antigravity CLI");
  await service.setAccountEnabled(legacy.connectionId, true);
  const saved = JSON.parse(stored).accounts[0];
  assert.equal(saved.channelId, "antigravity-cli");
  assert.equal(saved.connectionId, legacy.connectionId);
  assert.deepEqual(saved.grant, legacy.grant);
  await backup.replaceBackupAccounts([accountSchema.parse(legacy)]);
  assert.equal((await service.readAccounts()).length, 1);
});

test("cached OAuth source and personal overrides converge on one canonical provider", async () => {
  const providers = new ProviderConfigMap([
    {
      providerId: "oauth:agy-cli",
      providerName: "Old CLI",
      config: parseProviderConfig({
        access: { type: "oauth-account", channelId: "agy-cli" },
        api: { type: "anthropic-messages", baseUrl: "https://fixture.invalid/v1" },
        builtinModelIds: ["fixture"],
      }),
    },
  ]);
  const models = new ModelConfigRules([
    {
      type: "provider-model",
      providerId: "oauth:agy-cli",
      modelId: "fixture",
      config: ModelConfig.fromData({ enabled: true }),
    },
  ]);
  const source = createProviderAccountsSource(
    {
      read: async () => ({
        ...createAccountProviderConfigSnapshot("fixture", providers),
        modelRules: models,
      }),
      onDidChange: () => () => {},
    },
    {
      readAccounts: async () => [
        { ...legacy, status: "ready", models: accountSchema.parse(legacy).models },
      ],
      channelName: () => "Antigravity CLI",
      onDidChange: () => ({ dispose() {} }),
    },
  );
  const snapshot = await source.read();
  assert.deepEqual(
    snapshot.providers.rules().map((r) => r.providerId),
    ["oauth:antigravity-cli"],
  );
  const access = snapshot.providers.get("oauth:antigravity-cli")?.access;
  assert.equal(access?.type === "oauth-account" ? access.channelId : undefined, "antigravity-cli");
  assert.ok(
    snapshot.modelRules
      ?.rules()
      .every((r) => !("providerId" in r) || r.providerId !== "oauth:agy-cli"),
  );
  const result = new ProviderConfigResolver().resolve({
    lcodeBuiltinProviders: ProviderConfigMap.empty(),
    lcodeBuiltinModelRules: ModelConfigRules.empty(),
    accountProviders: snapshot.providers,
    accountModelRules: snapshot.modelRules,
    personalProviders: new ProviderConfigMap([
      {
        providerId: "oauth:agy-cli",
        providerName: "My CLI",
        config: parseProviderConfig({ routing: { version: 1, strategy: "primary-backup" } }),
      },
    ]),
    personalModels: models,
    personalProviderOrder: ["oauth:agy-cli"],
  });
  assert.deepEqual(
    result.effectiveProviders.rules().map((r) => r.providerId),
    ["oauth:antigravity-cli"],
  );
  assert.equal(result.effectiveProviders.getRule("oauth:antigravity-cli")?.providerName, "My CLI");
  assert.equal(
    result.effectiveProviders.get("oauth:antigravity-cli")?.routing?.strategy,
    "primary-backup",
  );
});
