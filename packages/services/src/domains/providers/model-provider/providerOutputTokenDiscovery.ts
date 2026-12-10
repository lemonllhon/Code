import {
  isApiKeyAccess,
  resolveApiKeyAccessKeys,
  resolveProviderNetworkConfig,
} from "@lcode/provider";
import type { ProviderSettingsFacade, ProviderSettingsView } from "@lcode/provider";
import type { ModelConnectivityResult } from "@lcode/shared";
import type { ProviderCatalogClient } from "./providerCatalogClient.js";
import type {
  ProviderSettingsConnectivityTester,
  ProviderSettingsConnectivityTestInput,
} from "./providerFacadeServices.js";

const UNKNOWN = { success: true, outputTokens: { source: "unknown" } } as const;

export function createProviderOutputTokenDiscovery(
  facade: ProviderSettingsFacade,
  catalog: ProviderCatalogClient,
  testConnectivity?: ProviderSettingsConnectivityTester,
) {
  const measurements = new Map<string, { controller: AbortController; operationId?: string }>();
  let disposed = false;
  const isCurrent = (view: ProviderSettingsView) =>
    !disposed && facade.getView().revision === view.revision;
  return {
    async read(
      input: ProviderSettingsConnectivityTestInput,
      view: ProviderSettingsView,
    ): Promise<ModelConnectivityResult> {
      const provider = view.providers.find((item) => item.providerId === input.providerId);
      const access = provider?.effectiveConfig.access;
      if (!provider?.enabled || !access || !isApiKeyAccess(access) || disposed) return UNKNOWN;
      try {
        const result = await catalog.listModels(
          {
            ...provider.effectiveConfig,
            network: resolveProviderNetworkConfig(
              provider.effectiveConfig.network,
              view.proxyProfiles,
            ),
          },
          { signal: AbortSignal.timeout(8_000) },
        );
        const limits = result.outputTokenLimits;
        if (isCurrent(view) && limits && Object.hasOwn(limits, input.modelId))
          return {
            success: true,
            outputTokens: { source: "catalog", maxOutputTokens: limits[input.modelId]! },
          };
      } catch {
        // 目录能力可选。读取失败时编辑器仍可显式走实测。
      }
      return UNKNOWN;
    },
    async measure(
      input: ProviderSettingsConnectivityTestInput,
      loadView: () => Promise<ProviderSettingsView>,
    ): Promise<ModelConnectivityResult> {
      if (!testConnectivity || disposed || measurements.has(input.providerId)) return UNKNOWN;
      const controller = new AbortController();
      // 取消可以发生在等待配置队列时；首个 await 之前就必须登记本次 owner。
      measurements.set(input.providerId, { controller, operationId: input.outputTokenOperationId });
      try {
        const view = await loadView();
        const provider = view.providers.find((item) => item.providerId === input.providerId);
        const access = provider?.effectiveConfig.access;
        if (
          controller.signal.aborted ||
          !isCurrent(view) ||
          !provider?.enabled ||
          provider.issues.length ||
          !access ||
          !isApiKeyAccess(access) ||
          resolveApiKeyAccessKeys(access).filter((key) => key.enabled !== false).length !== 1
        )
          return UNKNOWN;
        const result = await testConnectivity(
          { ...input, outputTokens: "measure", mode: "temporary" },
          controller.signal,
        );
        return !controller.signal.aborted && isCurrent(view) ? result : UNKNOWN;
      } finally {
        measurements.delete(input.providerId);
      }
    },
    cancel(input: ProviderSettingsConnectivityTestInput): ModelConnectivityResult {
      const active = measurements.get(input.providerId);
      if (input.outputTokenOperationId && active?.operationId === input.outputTokenOperationId)
        active.controller.abort();
      return UNKNOWN;
    },
    dispose() {
      disposed = true;
      for (const { controller } of measurements.values()) controller.abort();
      measurements.clear();
    },
  };
}
