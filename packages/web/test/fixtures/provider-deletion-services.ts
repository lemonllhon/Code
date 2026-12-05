import { appSettingsSchema, type ProviderAccount, type ProviderAccountView } from "@lcode/shared";
import { normalizeProviderAuthChannelId } from "@lcode/shared/provider-auth-identity";
import type {
  IProviderAccountService,
  IProviderSettingsService,
  IServiceAccessor,
} from "@lcode/services";
import {
  hasPersonalProviderState,
  ModelConfigRules,
  parseModelConfig,
  parseProviderConfig,
  ProviderConfigMap,
  ProviderConfigService,
  ProviderRegistryService,
  ProviderSettingsFacade,
  ProviderTemplateMap,
  type AccountProviderConfigSnapshot,
  type PersonalProviderConfigRepository,
  type ProviderConfigLayerSnapshot,
  type ProviderSettingsMutationTarget,
} from "../../../provider/src/index.js";

const BUILTIN_REVISION = "deletion-fixture-v1";
const OAUTH_CHANNEL_ID = "codex";
const OAUTH_PROVIDER_ID = `oauth:${OAUTH_CHANNEL_ID}`;
const API_PROVIDER_ID = "api-custom";

const defaultModelConfig = parseModelConfig({
  enabled: true,
  properties: {
    requiresMfjsToolSchema: false,
    contextWindow: 128_000,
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
    supportsMidConversationSystem: false,
  },
  optionSpecs: { maxOutputTokens: { max: 8192, map: "{}" } },
});

const builtinLayer: ProviderConfigLayerSnapshot = {
  revision: BUILTIN_REVISION,
  providers: ProviderConfigMap.empty(),
  providerTemplates: ProviderTemplateMap.empty(),
  models: new ModelConfigRules([{ type: "model", modelMatch: ".*", config: defaultModelConfig }]),
};

export function createProviderDeletionFixtureServices() {
  let personalSnapshot: ProviderConfigLayerSnapshot = {
    revision: "personal-1",
    proxyProfiles: [{ id: "proxy-1", name: "Fixture Proxy", httpProxy: "http://127.0.0.1:7890" }],
    providers: new ProviderConfigMap([
      {
        providerId: API_PROVIDER_ID,
        providerName: "Fixture API Provider",
        config: parseProviderConfig({
          group: "standard-personal",
          access: { type: "api-key", apiKey: "FIXTURE_NOT_REAL_KEY" },
          api: { type: "openai-chat-completions", baseUrl: "https://api.fixture.invalid/v1" },
          personalModelIds: ["api-model-1"],
          modelOrder: ["api-model-1"],
        }),
      },
      {
        providerId: OAUTH_PROVIDER_ID,
        config: parseProviderConfig({
          network: { mode: "profile", profileId: "proxy-1" },
          routing: { version: 1, strategy: "headroom-balance" },
        }),
      },
    ]),
    models: ModelConfigRules.empty(),
    providerOrder: [API_PROVIDER_ID, OAUTH_PROVIDER_ID],
    defaultModelSelection: { providerId: API_PROVIDER_ID, modelId: "api-model-1" },
  };

  let accounts: ProviderAccount[] = [
    {
      connectionId: "acc-1",
      channelId: OAUTH_CHANNEL_ID,
      displayName: "Codex Account 1",
      enabled: true,
      status: "ready",
      models: [{ id: "codex-model", name: "Codex Model", protocol: "openai-responses" }],
    },
    {
      connectionId: "acc-2",
      channelId: OAUTH_CHANNEL_ID,
      displayName: "Codex Account 2",
      enabled: true,
      status: "ready",
      models: [{ id: "codex-model", name: "Codex Model", protocol: "openai-responses" }],
    },
  ];

  let settings = appSettingsSchema.parse({
    providerExecutionPolicy: {
      providers: {
        [API_PROVIDER_ID]: { privacy: { emails: true } },
        [OAUTH_PROVIDER_ID]: { privacy: { emails: true } },
      },
    },
  });

  let personalRevision = 1;
  let accountRevision = 1;
  let failNextDeleteMessage: string | null = null;
  const saveCalls: string[] = [];
  const removeChannelCalls: string[] = [];
  const removeAccountCalls: string[] = [];
  const accountListeners = new Set<(view: ProviderAccountView) => void>();
  const accountSourceListeners = new Set<(reason: string) => void>();

  const buildAccountView = (): ProviderAccountView => ({
    revision: accountRevision,
    channels: [{ id: OAUTH_CHANNEL_ID, name: "OpenAI Codex", methods: [] }],
    accounts: [...accounts],
  });

  const buildAccountProviderSnapshot = (): AccountProviderConfigSnapshot => {
    const hasAccounts = accounts.some(
      (item) => normalizeProviderAuthChannelId(item.channelId) === OAUTH_CHANNEL_ID,
    );
    const enabled = accounts.some((item) => item.enabled);
    return {
      revision: `oauth-rev-${accountRevision}-${accounts.length}`,
      basedOnLCodeBuiltinRevision: BUILTIN_REVISION,
      providers: hasAccounts
        ? new ProviderConfigMap([
            {
              providerId: OAUTH_PROVIDER_ID,
              providerName: "OpenAI Codex",
              enabled,
              config: parseProviderConfig({
                group: "standard-personal",
                access: { type: "oauth-account", channelId: OAUTH_CHANNEL_ID },
                api: { type: "openai-responses", baseUrl: "https://oauth.invalid/v1" },
                builtinModelIds: ["codex-model"],
              }),
            },
          ])
        : ProviderConfigMap.empty(),
    };
  };

  const personalRepository: PersonalProviderConfigRepository = {
    read: async () => personalSnapshot,
    onDidChange: () => () => undefined,
    update: async (transform) => {
      const updated = transform(personalSnapshot);
      personalRevision++;
      personalSnapshot = {
        ...personalSnapshot,
        ...updated,
        revision: `personal-${personalRevision}`,
      };
      return personalSnapshot;
    },
  };

  const configService = new ProviderConfigService({
    lcodeBuiltinSource: { read: async () => builtinLayer, onDidChange: () => () => undefined },
    personalRepository,
  });

  const registry = new ProviderRegistryService({
    configSource: configService,
    accountSource: {
      read: async () => buildAccountProviderSnapshot(),
      onDidChange: (listener) => {
        accountSourceListeners.add(listener);
        return () => accountSourceListeners.delete(listener);
      },
    },
  });

  const mutationTarget: ProviderSettingsMutationTarget = {
    createPersonalProvider: (...args) => configService.createPersonalProvider(...args),
    savePersonalProviderOverlay: (...args) => configService.savePersonalProviderOverlay(...args),
    deletePersonalProvider: (...args) => configService.deletePersonalProvider(...args),
    reorderPersonalProviders: (...args) => configService.reorderPersonalProviders(...args),
    reorderPersonalModels: (...args) => configService.reorderPersonalModels(...args),
    addPersonalModel: (...args) => configService.addPersonalModel(...args),
    renamePersonalModel: (...args) => configService.renamePersonalModel(...args),
    deletePersonalModel: (...args) => configService.deletePersonalModel(...args),
    savePersonalModelDraft: (...args) => configService.savePersonalModelDraft(...args),
    setPersonalModelEnabled: (...args) => configService.setPersonalModelEnabled(...args),
    setProviderNetwork: (...args) => configService.setProviderNetwork(...args),
    setProviderRouting: (...args) => configService.setProviderRouting(...args),
    deleteProxyProfile: (...args) => configService.deleteProxyProfile(...args),
    refresh: (reason) => registry.refresh(reason),
  };

  const facade = new ProviderSettingsFacade(registry, mutationTarget);
  const ready = registry.start();

  const updateSettings = async (patch: unknown) => {
    const next = patch as typeof settings;
    const patchedProviders = next.providerExecutionPolicy?.providers ?? {};
    const providers = { ...settings.providerExecutionPolicy?.providers, ...patchedProviders };
    for (const [providerId, override] of Object.entries(patchedProviders)) {
      if (!override.context && !override.privacy) delete providers[providerId];
    }
    settings = appSettingsSchema.parse({
      ...settings,
      ...next,
      ...(next.providerExecutionPolicy
        ? {
            providerExecutionPolicy: {
              ...settings.providerExecutionPolicy,
              ...next.providerExecutionPolicy,
              ...(Object.keys(providers).length ? { providers } : { providers: undefined }),
            },
          }
        : {}),
    });
  };

  const runOnChannelEmptied = async (channelId: string) => {
    const providerId = `oauth:${normalizeProviderAuthChannelId(channelId)}`;
    await ready;
    const config = await configService.read();
    if (hasPersonalProviderState(config, providerId)) {
      await facade.deletePersonalProvider(providerId);
    }
    if (settings.providerExecutionPolicy?.providers?.[providerId]) {
      await updateSettings({ providerExecutionPolicy: { providers: { [providerId]: {} } } });
    }
  };

  const publishAccounts = () => {
    accountRevision++;
    const view = buildAccountView();
    for (const listener of accountListeners) listener(view);
    for (const listener of accountSourceListeners) listener("oauth-accounts");
    return view;
  };

  const unused = async () => {
    throw new Error("unused");
  };
  const providerAccountService: IProviderAccountService = {
    onDidChange: (listener) => {
      accountListeners.add(listener);
      return { dispose: () => accountListeners.delete(listener) };
    },
    getView: async () => buildAccountView(),
    checkinAccount: async () => buildAccountView(),
    checkinAll: async () => buildAccountView(),
    setAutomaticCheckin: async () => buildAccountView(),
    startAuthorization: unused,
    getAuthorization: unused,
    completeAuthorization: unused,
    cancelAuthorization: unused,
    refreshModels: async () => buildAccountView(),
    getQuota: async (connectionId) => ({
      connectionId,
      source: "upstream",
      status: "unsupported",
      stale: false,
      windows: [],
    }),
    async removeAccount(connectionId) {
      removeAccountCalls.push(connectionId);
      const target = accounts.find((item) => item.connectionId === connectionId);
      accounts = accounts.filter((item) => item.connectionId !== connectionId);
      const emptied =
        target &&
        !accounts.some(
          (item) =>
            normalizeProviderAuthChannelId(item.channelId) ===
            normalizeProviderAuthChannelId(target.channelId),
        );
      if (emptied && target) await runOnChannelEmptied(target.channelId);
      const next = publishAccounts();
      await registry.refresh("oauth-accounts");
      return next;
    },
    async removeChannelAccounts(channelId) {
      const canonical = normalizeProviderAuthChannelId(channelId);
      removeChannelCalls.push(canonical);
      accounts = accounts.filter(
        (item) => normalizeProviderAuthChannelId(item.channelId) !== canonical,
      );
      await runOnChannelEmptied(canonical);
      const next = publishAccounts();
      await registry.refresh("oauth-accounts");
      return next;
    },
    async setAccountEnabled(connectionId, enabled) {
      accounts = accounts.map((item) =>
        item.connectionId === connectionId ? { ...item, enabled } : item,
      );
      const next = publishAccounts();
      await registry.refresh("oauth-accounts");
      return next;
    },
  };

  const providerSettingsService: IProviderSettingsService = {
    onDidChange: (listener) => ({ dispose: facade.onDidChange(listener) }),
    getView: () => ready.then(() => facade.getView()),
    refresh: async (reason) => (await ready, facade.refresh(reason)),
    resolveModelConfig: async (input) => (await ready, facade.resolveModelConfig(input)),
    createPersonalProvider: async (input) => (await ready, facade.createPersonalProvider(input)),
    savePersonalProviderOverlay: async (id, value, metadata) => {
      await ready;
      saveCalls.push(id);
      return facade.savePersonalProviderOverlay(id, value, metadata);
    },
    deletePersonalProvider: async (id) => {
      await ready;
      if (failNextDeleteMessage) {
        const msg = failNextDeleteMessage;
        failNextDeleteMessage = null;
        throw new Error(msg);
      }
      return facade.deletePersonalProvider(id);
    },
    reorderPersonalProviders: async (ids) => (await ready, facade.reorderPersonalProviders(ids)),
    reorderPersonalModels: async (id, ids) => (await ready, facade.reorderPersonalModels(id, ids)),
    addPersonalModel: async (id, m, v, r) => (await ready, facade.addPersonalModel(id, m, v, r)),
    renamePersonalModel: async (id, f, t) => (await ready, facade.renamePersonalModel(id, f, t)),
    deletePersonalModel: async (id, m) => (await ready, facade.deletePersonalModel(id, m)),
    savePersonalModelDraft: async (input) => (await ready, facade.savePersonalModelDraft(input)),
    setPersonalModelEnabled: async (id, m, e) => (
      await ready, facade.setPersonalModelEnabled(id, m, e)
    ),
    setProviderNetwork: async (id, net) => (await ready, facade.setProviderNetwork(id, net)),
    setProviderRouting: async (input) => (await ready, facade.setProviderRouting(input)),
    deleteProxyProfile: async (id) => (await ready, facade.deleteProxyProfile(id)),
    listRemoteModels: async () => ({ models: [] }),
    testModelConnectivity: async () => ({ success: true }),
    getApiKeysJson: async () => "[]",
    onDidProbeApiKeys: () => ({ dispose: () => {} }),
    cancelApiKeyProbe: async () => {},
    probeApiKeys: async () => [],
  };

  const services = {
    providerSettingsService,
    providerAccountService,
    settingService: { get: async () => settings, update: updateSettings },
    usageStatsService: {
      getProviderUsageSnapshot: async () => {
        throw new Error("fixture usage unused");
      },
    },
  } as unknown as IServiceAccessor;

  const bridge = {
    failNextDelete: (message: string) => {
      failNextDeleteMessage = message;
    },
    view: () => providerSettingsService.getView(),
    accounts: () => [...accounts],
    settings: () => settings,
    personalSnapshot: () => ({
      providerIds: personalSnapshot.providers.keys(),
      defaultModelSelection: personalSnapshot.defaultModelSelection,
      proxyProfiles: personalSnapshot.proxyProfiles ?? [],
    }),
    saveCalls: () => [...saveCalls],
    removeChannelCalls: () => [...removeChannelCalls],
    removeAccountCalls: () => [...removeAccountCalls],
    deleteProxyProfile: (profileId: string) =>
      providerSettingsService.deleteProxyProfile!(profileId),
  };

  return { services, bridge };
}
