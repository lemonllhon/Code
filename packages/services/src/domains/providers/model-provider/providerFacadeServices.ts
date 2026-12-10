import type { Event } from "@lcode/rpc";
import type {
  ModelConnectivityResult,
  ProviderApiQuotaSnapshot,
  ProxyProfile,
  ProxyConnectivityResult,
} from "@lcode/shared";
import {
  resolveProviderNetworkConfig,
  isApiKeyAccess,
  resolveApiKeyAccessKeys,
} from "@lcode/provider";
import { ServiceChannels } from "@lcode/shared";
import {
  type ModelConfigObject,
  type ModelId,
  type ModelSelection,
  type ModelSelectionView,
  type ModelSelectionViewInput,
  type ProviderConfigObject,
  type ProviderId,
  type ProviderSettingsFacade,
  type ProviderSettingsCreationResult,
  type ModelConfigResolution,
  type ProviderSettingsView,
  type ResolveModelConfigInput,
  type SavePersonalModelDraftInput,
} from "@lcode/provider";
import { createServiceDescriptor } from "#src/di/descriptors.js";
import {
  createProviderCatalogClient,
  type ProviderApiKeyProbeResult,
  type ProviderCatalogClient,
  type ProviderRemoteModelCatalog,
} from "./providerCatalogClient.js";
import type { ProviderApiKeyProbeProgress } from "./providerApiKeyProbe.js";
import { ProviderApiKeyQuotas, readProviderViewApiKeyQuotas } from "./providerApiKeyQuotas.js";
import { compactProviderSettingsView } from "./providerSettingsCompactView.js";
import { createProviderOutputTokenDiscovery } from "./providerOutputTokenDiscovery.js";
import { providerConnectivityUnavailable } from "./providerSettingsConnectivity.js";

export type {
  ProviderSettingsProviderView,
  ModelSelectionView,
  ModelSelectionViewInput,
  ProviderSettingsView,
} from "@lcode/provider";
export type { ProviderApiKeyProbeResult, ProviderRemoteModelCatalog };
export type { ProviderApiKeyProbeProgress };
export interface ProviderApiKeyProbeEvent extends ProviderApiKeyProbeProgress {
  readonly providerId: ProviderId;
  readonly operationId: string;
}

export interface IProviderSettingsService {
  readApiKeyRoutingPage(
    input: Parameters<ProviderSettingsFacade["readApiKeyRoutingPage"]>[0],
  ): Promise<ReturnType<ProviderSettingsFacade["readApiKeyRoutingPage"]>>;
  setApiKeyRoutingMetadata(
    input: Parameters<ProviderSettingsFacade["setApiKeyRoutingMetadata"]>[0],
  ): Promise<ProviderSettingsView>;
  setProviderRouting(
    input: Parameters<ProviderSettingsFacade["setProviderRouting"]>[0],
  ): Promise<ProviderSettingsView>;
  importProxyProfiles(text: string): Promise<ProviderSettingsView>;
  saveProxyProfile(profile: ProxyProfile): Promise<ProviderSettingsView>;
  deleteProxyProfile(id: string): Promise<ProviderSettingsView>;
  testProxyProfiles(
    ids?: readonly string[],
    operationId?: string,
  ): Promise<readonly ProxyConnectivityResult[]>;
  cancelProxyTest(operationId: string): Promise<void>;
  setProviderNetwork(
    providerId: ProviderId,
    network: ProviderConfigObject["network"],
  ): Promise<ProviderSettingsView>;
  readonly onDidChange: Event<ProviderSettingsView>;
  readonly onDidProbeApiKeys: Event<ProviderApiKeyProbeEvent>;
  /** 大 Key 列表以 apiKeySummary/apiKeysOmitted 表示，管理窗口再按需读取。 */
  getView(): Promise<ProviderSettingsView>;
  /** 完整 Key 按需传输为 JSON 文本，Renderer 在 Worker 中解析。 */
  getApiKeysJson(providerId: ProviderId): Promise<string>;
  refresh(reason: string): Promise<ProviderSettingsView>;
  createPersonalProvider(
    input?: Parameters<ProviderSettingsFacade["createPersonalProvider"]>[0],
  ): Promise<ProviderSettingsCreationResult>;
  resolveModelConfig(input: ResolveModelConfigInput): Promise<ModelConfigResolution>;
  savePersonalProviderOverlay(
    providerId: ProviderId,
    config: ProviderConfigObject,
    metadata?: Parameters<ProviderSettingsFacade["savePersonalProviderOverlay"]>[2],
  ): Promise<ProviderSettingsView>;
  deletePersonalProvider(providerId: ProviderId): Promise<ProviderSettingsView>;
  reorderPersonalProviders(providerIds: readonly ProviderId[]): Promise<ProviderSettingsView>;
  reorderPersonalModels(
    providerId: ProviderId,
    modelIds: readonly ModelId[],
  ): Promise<ProviderSettingsView>;
  addPersonalModel(
    providerId: ProviderId,
    modelId: ModelId,
    config: ModelConfigObject,
    useRecommendedConfig?: boolean,
  ): Promise<ProviderSettingsView>;
  renamePersonalModel(
    providerId: ProviderId,
    currentModelId: ModelId,
    nextModelId: ModelId,
  ): Promise<ProviderSettingsView>;
  deletePersonalModel(providerId: ProviderId, modelId: ModelId): Promise<ProviderSettingsView>;
  savePersonalModelDraft(input: SavePersonalModelDraftInput): Promise<ProviderSettingsView>;
  setPersonalModelEnabled(
    providerId: ProviderId,
    modelId: ModelId,
    enabled: boolean,
  ): Promise<ProviderSettingsView>;
  /** 缺省测试已发布 Model；temporary 由目标 Environment 只读解析一次性 Model。 */
  testModelConnectivity(
    input: ProviderSettingsConnectivityRequest,
  ): Promise<ModelConnectivityResult>;
  listRemoteModels(providerId: ProviderId): Promise<ProviderRemoteModelCatalog>;
  probeApiKeys(
    providerId: ProviderId,
    keyIds?: readonly string[],
    options?: { readonly operationId: string; readonly streamResults?: boolean },
  ): Promise<readonly ProviderApiKeyProbeResult[]>;
  cancelApiKeyProbe(providerId: ProviderId, operationId: string): Promise<void>;
  getApiKeyQuotas?(
    providerId: ProviderId,
    options?: { readonly force?: boolean; readonly keyIds?: readonly string[] },
  ): Promise<ProviderApiQuotaSnapshot>;
}

export const IProviderSettingsService = createServiceDescriptor<IProviderSettingsService>(
  ServiceChannels.ProviderSettings,
);

export interface ProviderSettingsConnectivityTestInput {
  readonly workspacePath: string;
  readonly workspaceIdentity?: string;
  readonly providerId: ProviderId;
  readonly modelId: ModelId;
  readonly mode?: "temporary";
  readonly outputTokens?: "catalog" | "measure" | "cancel";
  readonly outputTokenOperationId?: string;
}

type ProviderSettingsConnectivityRequest = ProviderSettingsConnectivityTestInput;

export type ProviderSettingsConnectivityTester = (
  input: ProviderSettingsConnectivityTestInput,
  signal?: AbortSignal,
) => Promise<ModelConnectivityResult>;

export interface IModelSelectionService {
  readonly onDidChange: Event<ModelSelectionView>;
  getView(input?: ModelSelectionViewInput): Promise<ModelSelectionView>;
}

export interface ModelSelectionConfiguredDefaultSource {
  read(): Promise<ModelSelection | undefined>;
  onDidChange?(listener: () => void): () => void;
}

export const IModelSelectionService = createServiceDescriptor<IModelSelectionService>(
  ServiceChannels.ModelSelection,
);

export function createProviderSettingsService(
  facade: ProviderSettingsFacade,
  ensureReady: () => Promise<void> = async () => {},
  testConnectivity?: ProviderSettingsConnectivityTester,
  providedCatalogClient?: ProviderCatalogClient,
  testProxies?: (
    profiles: readonly ProxyProfile[],
    signal?: AbortSignal,
  ) => Promise<readonly ProxyConnectivityResult[]>,
  providedApiKeyQuotas?: ProviderApiKeyQuotas,
): IProviderSettingsService & { dispose(): void } {
  const catalogClient = providedCatalogClient ?? createProviderCatalogClient();
  const apiKeyQuotas = providedApiKeyQuotas ?? new ProviderApiKeyQuotas(() => globalThis.fetch);
  const probes = new Map<
    string | symbol,
    { providerId: ProviderId; controller: AbortController }
  >();
  const probeListeners = new Set<(event: ProviderApiKeyProbeEvent) => void>();
  let disposed = false;
  const proxyChecks = new Map<string | symbol, AbortController>();
  const outputTokens = createProviderOutputTokenDiscovery(facade, catalogClient, testConnectivity);
  const compact = async (run: () => Promise<ProviderSettingsView>) => {
    await ensureReady();
    return compactProviderSettingsView(await run());
  };
  return {
    importProxyProfiles: (text) => compact(() => facade.importProxyProfiles(text)),
    saveProxyProfile: (profile) => compact(() => facade.saveProxyProfile(profile)),
    deleteProxyProfile: (id) => compact(() => facade.deleteProxyProfile(id)),
    async testProxyProfiles(ids, operationId) {
      if (disposed || !testProxies) throw new Error("Proxy testing is unavailable");
      const owner = operationId ?? Symbol();
      if (proxyChecks.has(owner)) throw new Error("Proxy test is already running");
      const controller = new AbortController();
      proxyChecks.set(owner, controller);
      try {
        await ensureReady();
        await facade.waitForProviderOperations("@proxy-library");
        if (controller.signal.aborted) return [];
        const profiles = facade.getView().proxyProfiles ?? [];
        const selected = ids ? profiles.filter((profile) => ids.includes(profile.id)) : profiles;
        return await testProxies(selected, controller.signal);
      } finally {
        proxyChecks.delete(owner);
      }
    },
    async cancelProxyTest(operationId) {
      proxyChecks.get(operationId)?.abort();
    },
    setProviderNetwork: (providerId, network) =>
      compact(() => facade.setProviderNetwork(providerId, network)),
    async readApiKeyRoutingPage(input) {
      await ensureReady();
      await facade.waitForProviderOperations(input.providerId);
      return facade.readApiKeyRoutingPage(input);
    },
    setApiKeyRoutingMetadata: (input) => compact(() => facade.setApiKeyRoutingMetadata(input)),
    async setProviderRouting(input) {
      return compactProviderSettingsView(await facade.setProviderRouting(input));
    },
    onDidChange: toEvent((listener) =>
      facade.onDidChange((view) => listener(compactProviderSettingsView(view))),
    ),
    onDidProbeApiKeys: toEvent((listener) => {
      probeListeners.add(listener);
      return () => probeListeners.delete(listener);
    }),
    getView: async () => {
      await ensureReady();
      return compactProviderSettingsView(facade.getView());
    },
    getApiKeysJson: async (providerId) => {
      await ensureReady();
      await facade.waitForProviderOperations(providerId);
      const provider = facade.getView().providers.find((item) => item.providerId === providerId);
      if (!provider) throw new Error(`Provider 不存在: ${providerId}`);
      const access = provider.effectiveConfig.access;
      return JSON.stringify(isApiKeyAccess(access) ? resolveApiKeyAccessKeys(access) : []);
    },
    refresh: (reason) => compact(() => facade.refresh(reason)),
    createPersonalProvider: async (input) => {
      await ensureReady();
      const result = await facade.createPersonalProvider(input);
      return { ...result, view: compactProviderSettingsView(result.view) };
    },
    resolveModelConfig: async (input) => {
      await ensureReady();
      return facade.resolveModelConfig(input);
    },
    savePersonalProviderOverlay: (providerId, config, metadata) =>
      compact(() => {
        apiKeyQuotas.invalidateProvider(providerId);
        return facade.savePersonalProviderOverlay(providerId, config, metadata);
      }),
    deletePersonalProvider: (providerId) =>
      compact(() => {
        apiKeyQuotas.invalidateProvider(providerId);
        return facade.deletePersonalProvider(providerId);
      }),
    reorderPersonalProviders: (providerIds) =>
      compact(() => facade.reorderPersonalProviders(providerIds)),
    reorderPersonalModels: (providerId, modelIds) =>
      compact(() => facade.reorderPersonalModels(providerId, modelIds)),
    addPersonalModel: (providerId, modelId, config, useRecommendedConfig) =>
      compact(() => facade.addPersonalModel(providerId, modelId, config, useRecommendedConfig)),
    renamePersonalModel: (providerId, currentModelId, nextModelId) =>
      compact(() => facade.renamePersonalModel(providerId, currentModelId, nextModelId)),
    deletePersonalModel: (providerId, modelId) =>
      compact(() => facade.deletePersonalModel(providerId, modelId)),
    savePersonalModelDraft: (input) => compact(() => facade.savePersonalModelDraft(input)),
    setPersonalModelEnabled: (providerId, modelId, enabled) =>
      compact(() => facade.setPersonalModelEnabled(providerId, modelId, enabled)),
    testModelConnectivity: async (input) => {
      if (input.outputTokens === "cancel") return outputTokens.cancel(input);
      if (input.outputTokens === "measure")
        return outputTokens.measure(input, async () => {
          await ensureReady();
          await facade.waitForProviderOperations(input.providerId);
          return facade.getView();
        });
      await ensureReady();
      if (!testConnectivity && input.outputTokens !== "catalog") {
        throw new Error("当前 Environment 未装配模型连通性测试能力");
      }
      await facade.waitForProviderOperations(input.providerId);
      const view = facade.getView();
      if (input.outputTokens === "catalog") return outputTokens.read(input, view);
      const unavailable = providerConnectivityUnavailable(
        view.providers.find((item) => item.providerId === input.providerId),
        input.modelId,
        input.mode === "temporary",
      );
      if (unavailable) return unavailable;
      return testConnectivity!({
        workspacePath: input.workspacePath,
        ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
        providerId: input.providerId,
        modelId: input.modelId,
        ...(input.mode ? { mode: input.mode } : {}),
      });
    },
    listRemoteModels: async (providerId) => {
      await ensureReady();
      await facade.waitForProviderOperations(providerId);
      const provider = facade.getView().providers.find((item) => item.providerId === providerId);
      if (!provider) throw new Error(`Provider 不存在: ${providerId}`);
      return catalogClient.listModels({
        ...provider.effectiveConfig,
        network: resolveProviderNetworkConfig(
          provider.effectiveConfig.network,
          facade.getView().proxyProfiles,
        ),
      });
    },
    probeApiKeys: async (providerId, keyIds, options) => {
      if (disposed) throw new Error("Provider Settings Service 已 dispose");
      const controller = new AbortController();
      const operationId = options?.operationId;
      const owner = operationId ?? Symbol();
      if (operationId && probes.has(operationId))
        throw new Error("API Key probe is already running");
      // 在首个 await 前登记 owner，取消命令也能中断等待配置事务的检测。
      probes.set(owner, { providerId, controller });
      try {
        await ensureReady();
        await facade.waitForProviderOperations(providerId);
        if (controller.signal.aborted) return [];
        const provider = facade.getView().providers.find((item) => item.providerId === providerId);
        if (!provider) throw new Error(`Provider 不存在: ${providerId}`);
        const results = await catalogClient.probeApiKeys(
          {
            ...provider.effectiveConfig,
            network: resolveProviderNetworkConfig(
              provider.effectiveConfig.network,
              facade.getView().proxyProfiles,
            ),
          },
          keyIds,
          {
            signal: controller.signal,
            onProgress: operationId
              ? (progress) => {
                  for (const listener of probeListeners)
                    listener({ ...progress, providerId, operationId });
                }
              : undefined,
          },
        );
        return options?.streamResults ? [] : results;
      } finally {
        probes.delete(owner);
      }
    },
    cancelApiKeyProbe: async (providerId, operationId) => {
      const probe = probes.get(operationId);
      if (probe?.providerId === providerId) probe.controller.abort();
    },
    getApiKeyQuotas: async (providerId, options) => {
      if (disposed) throw new Error("Provider Settings Service 已 dispose");
      await ensureReady();
      await facade.waitForProviderOperations(providerId);
      return readProviderViewApiKeyQuotas(apiKeyQuotas, facade.getView(), providerId, options);
    },
    dispose: () => {
      disposed = true;
      outputTokens.dispose();
      if (!providedApiKeyQuotas) apiKeyQuotas.dispose();
      if (!providedCatalogClient) catalogClient.dispose?.();
      for (const controller of proxyChecks.values()) controller.abort();
      proxyChecks.clear();
      for (const probe of probes.values()) probe.controller.abort();
      probes.clear();
      probeListeners.clear();
    },
  };
}

export { createModelSelectionService } from "./modelSelectionService.js";

function toEvent<T>(subscribe: (listener: (event: T) => void) => () => void): Event<T> {
  return (listener) => {
    const dispose = subscribe(listener);
    return { dispose };
  };
}
