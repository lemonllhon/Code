import {
  ModelConfig,
  ModelConfigRules,
  normalizeProviderAuthConfig,
  ProviderConfigMap,
  parseProviderConfig,
  type AccountProviderConfigSnapshot,
  type ProviderSource,
  type ModelConfigRule,
} from "@lcode/provider";
import type { ProviderAccounts } from "./providerAccounts.js";
import { mergeModelBilling, type AccountModelCatalog, type ModelBilling } from "@lcode/shared";
import { normalizeProviderAuthChannelId } from "@lcode/shared/provider-auth-identity";
import {
  createAuthModelOptionSpecs,
  type AuthModel,
  type AuthWireProtocol,
} from "@lcode/provider-node";

export function oauthProviderId(channelId: string): string {
  return `oauth:${normalizeProviderAuthChannelId(channelId)}`;
}
export function createProviderAccountsSource(
  base: ProviderSource<AccountProviderConfigSnapshot> & {
    refresh?(reason: string): Promise<AccountProviderConfigSnapshot>;
  },
  accounts: Pick<ProviderAccounts, "readAccounts" | "channelName" | "onDidChange"> &
    Partial<Pick<ProviderAccounts, "readAccountsSnapshot">>,
) {
  let cachedProjection:
    | { readonly key: string; readonly snapshot: AccountProviderConfigSnapshot }
    | undefined;

  function projectFromAccounts(
    snapshot: AccountProviderConfigSnapshot,
    accountList: Awaited<ReturnType<typeof accounts.readAccounts>>,
  ): AccountProviderConfigSnapshot {
    const normalized = normalizeProviderAuthConfig({
      providers: snapshot.providers,
      models: snapshot.modelRules ?? ModelConfigRules.empty(),
    });
    let providers = normalized.providers;
    // 缓存中的旧 OAuth 规则不能在渠道移除后重新出现；只按 access 清理，保留同名 API 供应商。
    const retiredIds = new Set(
      providers
        .rules()
        .filter(
          (rule) =>
            rule.config.access?.type === "oauth-account" &&
            rule.config.access.channelId === "antigravity",
        )
        .map((rule) => rule.providerId),
    );
    for (const id of retiredIds) providers = providers.delete(id);
    const rules: ModelConfigRule[] = [];
    const modelCatalog: AccountModelCatalog = {};
    const pools = new Map<
      string,
      {
        channelId: string;
        name: string;
        protocol: AuthWireProtocol;
        models: Map<string, AuthModel>;
        billing: Map<string, (ModelBilling | undefined)[]>;
      }
    >();
    for (const account of accountList) {
      const channelId = normalizeProviderAuthChannelId(account.channelId);
      const id = oauthProviderId(channelId);
      let pool = pools.get(id);
      if (!pool) {
        pool = {
          channelId,
          name: accounts.channelName(channelId),
          protocol: account.models[0]?.protocol ?? "openai-chat-completions",
          models: new Map(),
          billing: new Map(),
        };
        pools.set(id, pool);
      }
      for (const model of account.models) {
        if (!account.enabled) continue;
        if (!pool.models.has(model.id)) pool.models.set(model.id, model);
        const prices = pool.billing.get(model.id) ?? [];
        prices.push(model.billing);
        pool.billing.set(model.id, prices);
      }
    }
    for (const [providerId, pool] of pools) {
      modelCatalog[providerId] = Object.fromEntries(
        [...pool.models].map(([id, model]) => {
          const billing = mergeModelBilling(pool.billing.get(id) ?? []);
          return [id, { name: model.name || id, ...(billing ? { billing } : {}) }];
        }),
      );
      providers = providers.setRule({
        providerId,
        providerName: pool.name,
        enabled: pool.models.size > 0,
        config: parseProviderConfig({
          group: "standard-personal",
          access: { type: "oauth-account", channelId: pool.channelId },
          api: { type: pool.protocol, baseUrl: "https://oauth.invalid/v1" },
          builtinModelIds: [...pool.models.keys()],
        }),
      });
      for (const [modelId, model] of pool.models)
        rules.push({
          type: "provider-model",
          providerId,
          modelId,
          config: ModelConfig.fromData({
            enabled: true,
            properties: {
              requiresMfjsToolSchema: false,
              contextWindow: model.contextWindow ?? model.maxContextWindow ?? 128000,
              inputFormat: {
                supportsText: model.inputModalities?.includes("text") ?? true,
                supportsImage: model.inputModalities?.includes("image") ?? model.images ?? false,
                supportsVideo: model.inputModalities?.includes("video") ?? false,
                supportsAudio: model.inputModalities?.includes("audio") ?? false,
                supportsPdf: model.inputModalities?.includes("pdf") ?? false,
              },
              outputFormat: { supportsText: true },
              supportsToolCall: model.toolCall ?? true,
              // OAuth 插件可独立声明结构化输出。旧目录没有声明时仍沿用关闭语义。
              supportsJsonSchemaOutput: model.supportsJsonSchemaOutput ?? false,
              supportsResponsesImageGeneration: model.supportsResponsesImageGeneration,
              supportsNativeWebSearch: pool.channelId === "cursor",
              supportsMidConversationSystem: true,
            },
            optionSpecs: createAuthModelOptionSpecs(
              model,
              pool.channelId === "codex" || pool.channelId === "chatgpt-api",
            ),
          }),
        });
    }
    const modelRules = new ModelConfigRules([
      ...normalized.models
        .rules()
        .filter((rule) => !("providerId" in rule && retiredIds.has(rule.providerId))),
      ...rules,
    ]);
    return {
      ...snapshot,
      providers: new ProviderConfigMap(providers.rules()),
      modelRules,
      modelCatalog,
      revision: `${snapshot.revision}:oauth:${JSON.stringify([providers.toJSON(), rules.map((rule) => rule.config.toJSON()), modelCatalog])}`,
    };
  }

  return {
    read: async () => {
      const [baseSnapshot, accountsSnap] = await Promise.all([
        base.read(),
        accounts.readAccountsSnapshot
          ? accounts.readAccountsSnapshot()
          : accounts.readAccounts().then((list) => ({ accounts: list, cacheKey: undefined })),
      ]);
      const cacheKey = accountsSnap.cacheKey
        ? `${baseSnapshot.revision}\0${accountsSnap.cacheKey}`
        : undefined;
      if (cacheKey && cachedProjection?.key === cacheKey) {
        return cachedProjection.snapshot;
      }
      const projected = projectFromAccounts(
        baseSnapshot,
        accountsSnap.accounts as Awaited<ReturnType<typeof accounts.readAccounts>>,
      );
      cachedProjection = cacheKey ? { key: cacheKey, snapshot: projected } : undefined;
      return projected;
    },
    refresh: async (reason: string) => {
      cachedProjection = undefined;
      const [baseSnapshot, accountList] = await Promise.all([
        base.refresh?.(reason) ?? base.read(),
        accounts.readAccounts(),
      ]);
      return projectFromAccounts(baseSnapshot, accountList);
    },
    onDidChange(listener: (reason: string) => void) {
      const offBase = base.onDidChange((reason) => {
        cachedProjection = undefined;
        listener(reason);
      });
      const offAccounts = accounts.onDidChange(() => {
        cachedProjection = undefined;
        listener("oauth-accounts");
      });
      return () => {
        offBase();
        offAccounts.dispose();
      };
    },
  };
}
