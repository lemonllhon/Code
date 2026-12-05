import assert from "node:assert/strict";
import test from "node:test";
import {
  hasPersonalProviderState,
  ModelConfigRules,
  parseModelConfig,
  parseProviderConfig,
  ProviderConfigMap,
  ProviderConfigResolver,
  RoutingRecovery,
} from "../src/index.js";
import { createMembershipFixture } from "./model-membership.fixture.js";

test("resolver suppresses orphaned sparse oauth:* personal overlays after last account disappears", async (t) => {
  const fixture = await createMembershipFixture(t);
  fixture.account.providers = fixture.account.providers.set(
    "oauth:codex",
    parseProviderConfig({
      group: "standard-personal",
      access: { type: "oauth-account", channelId: "codex" },
      api: { type: "openai-responses", baseUrl: "https://oauth.invalid/v1" },
      builtinModelIds: ["codex-1"],
    }),
  );
  await fixture.registry.refresh("account-added");

  // 写入代理与路由覆盖，形成仅有稀疏字段的 personalProviders["oauth:codex"]。
  await fixture.settings.setProviderNetwork("oauth:codex", { mode: "direct" });
  await fixture.settings.setProviderRouting({
    providerId: "oauth:codex",
    routing: { version: 1, strategy: "headroom-balance" },
    expectedRevision: fixture.settings.getView().revision,
  });
  assert.ok(
    fixture.settings.getView().providers.some((provider) => provider.providerId === "oauth:codex"),
    "active OAuth provider appears while account source provides it",
  );

  // 模拟最后一个账号被移除后，accountProviders 不再包含 oauth:codex，但 personal 覆盖尚未清理。
  fixture.account.providers = ProviderConfigMap.empty();
  await fixture.registry.refresh("last-account-removed");

  assert.equal(
    fixture.settings.getView().providers.some((provider) => provider.providerId === "oauth:codex"),
    false,
    "orphaned sparse oauth:* personal overlay must not project as a broken ghost provider",
  );
});

test("resolver retains explicit non-OAuth api-key custom provider even with oauth: prefix", () => {
  const resolver = new ProviderConfigResolver();
  const resolved = resolver.resolve({
    lcodeBuiltinProviders: ProviderConfigMap.empty(),
    accountProviders: ProviderConfigMap.empty(),
    lcodeBuiltinModelRules: ModelConfigRules.empty(),
    personalModels: ModelConfigRules.empty(),
    personalProviders: new ProviderConfigMap([
      {
        providerId: "oauth:custom-api",
        providerName: "Custom API",
        config: parseProviderConfig({
          group: "standard-personal",
          access: { type: "api-key", apiKey: "fixture-key" },
          api: { type: "openai-chat-completions", baseUrl: "https://fixture.invalid/v1" },
        }),
      },
      {
        providerId: "oauth:orphan-channel",
        config: parseProviderConfig({
          network: { mode: "direct" },
        }),
      },
    ]),
  });
  assert.deepEqual(
    resolved.resolvedProviders.map((provider) => provider.providerId),
    ["oauth:custom-api"],
  );
});

test("deletePersonalProvider clears matching defaultModelSelection and legacy OAuth aliases while keeping unrelated selection", async (t) => {
  const fixture = await createMembershipFixture(t);
  await fixture.repository.update((current) => ({
    ...current,
    defaultModelSelection: {
      providerId: "personal",
      modelId: "Custom",
    },
  }));
  assert.deepEqual(fixture.repository.snapshot.defaultModelSelection, {
    providerId: "personal",
    modelId: "Custom",
  });

  // 删除指向默认模型的供应商后，默认模型选择同步清空。
  await fixture.settings.deletePersonalProvider("personal");
  assert.equal(fixture.repository.snapshot.defaultModelSelection, undefined);

  // 删除其他供应商不会影响当前无关默认选择。
  const created = await fixture.settings.createPersonalProvider({ providerName: "Second" });
  await fixture.repository.update((current) => ({
    ...current,
    defaultModelSelection: {
      providerId: "other",
      modelId: "Custom",
    },
  }));
  await fixture.settings.deletePersonalProvider(created.providerId);
  assert.deepEqual(fixture.repository.snapshot.defaultModelSelection, {
    providerId: "other",
    modelId: "Custom",
  });

  // 清理历史别名 oauth:agy-cli 的默认选择、个人覆盖、模型规则与排序。
  await fixture.repository.update((current) => ({
    ...current,
    providers: current.providers.setRule({
      providerId: "oauth:agy-cli",
      config: parseProviderConfig({ network: { mode: "direct" } }),
    }),
    models: current.models.setExact(
      "oauth:agy-cli",
      "gemini-3",
      parseModelConfig({ enabled: false }),
      true,
    ),
    providerOrder: [...(current.providerOrder ?? []), "oauth:agy-cli"],
    defaultModelSelection: {
      providerId: "oauth:agy-cli",
      modelId: "gemini-3",
    },
  }));
  const beforeDelete = await fixture.service.read();
  assert.equal(hasPersonalProviderState(beforeDelete, "oauth:antigravity-cli"), true);

  await fixture.settings.deletePersonalProvider("oauth:antigravity-cli");
  const afterDelete = await fixture.service.read();
  assert.equal(hasPersonalProviderState(afterDelete, "oauth:antigravity-cli"), false);
  assert.equal(afterDelete.personalDefaultModelSelection, undefined);
  assert.equal(afterDelete.personalProviders.has("oauth:agy-cli"), false);
  assert.equal(afterDelete.personalProviderOrder?.includes("oauth:agy-cli"), false);
});

test("deleting an OAuth personal overlay releases referenced proxy profile", async (t) => {
  const fixture = await createMembershipFixture(t);
  await fixture.settings.importProxyProfiles("http://127.0.0.1:7890");
  const profileId = fixture.settings.getView().proxyProfiles![0]!.id;

  fixture.account.providers = fixture.account.providers.set(
    "oauth:codex",
    parseProviderConfig({
      group: "standard-personal",
      access: { type: "oauth-account", channelId: "codex" },
      api: { type: "openai-responses", baseUrl: "https://oauth.invalid/v1" },
      builtinModelIds: [],
    }),
  );
  await fixture.registry.refresh("account-added");
  await fixture.settings.setProviderNetwork("oauth:codex", { mode: "profile", profileId });
  await assert.rejects(fixture.settings.deleteProxyProfile(profileId), /PROXY_PROFILE_IN_USE/u);

  fixture.account.providers = ProviderConfigMap.empty();
  await fixture.settings.deletePersonalProvider("oauth:codex");
  await fixture.settings.deleteProxyProfile(profileId);
  assert.equal(fixture.settings.getView().proxyProfiles?.length ?? 0, 0);
});

test("RoutingRecovery.forgetMatching removes only matching account cooling records", () => {
  const recovery = new RoutingRecovery();
  const now = 10_000;
  const keyA = JSON.stringify(["account", "codex", "acc-a", 0]);
  const keyB = JSON.stringify(["account", "codex", "acc-b", 0]);
  const permitA = recovery.reserve([keyA], "req-a", now);
  recovery.dispatch(permitA, now);
  recovery.fail(permitA, [keyA], now + 60_000);
  const permitB = recovery.reserve([keyB], "req-b", now);
  recovery.dispatch(permitB, now);
  recovery.fail(permitB, [keyB], now + 60_000);

  assert.equal(recovery.available([keyA], now), false);
  assert.equal(recovery.available([keyB], now), false);

  recovery.forgetMatching((id) => id.includes('"acc-a"'));
  assert.equal(recovery.available([keyA], now), true);
  assert.equal(recovery.available([keyB], now), false);
  assert.equal(recovery.count(), 1);
});
