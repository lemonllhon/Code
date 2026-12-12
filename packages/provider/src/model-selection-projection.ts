import type { AccountModelCatalog } from "@lcode/shared/model-catalog";
import type { ModelSelectionProviderView } from "./facades.js";
import type { ProviderRegistryView } from "./registry.js";
import { serializeRegistryProviderConfig, serializeRegistryModelConfig } from "./resolver.js";

/** 把一个已进入 Registry 的 Provider 投影为标准模型选择候选。调用方负责产品作用域。 */
export function projectModelSelectionProviderView(
  provider: ProviderRegistryView["providers"][number],
  catalog?: AccountModelCatalog,
): ModelSelectionProviderView {
  return Object.freeze({
    providerId: provider.providerId,
    providerName: provider.providerName,
    templateId: provider.templateId,
    // 候选只描述选择资格；执行仍从 Registry 读取完整凭据池。
    config: serializeRegistryProviderConfig(provider.config, false),
    models: Object.freeze(
      provider.models.map((model) =>
        Object.freeze({
          modelId: model.modelId,
          ...(model.legacyEnabledAsHigh ? { legacyEnabledAsHigh: true as const } : {}),
          ...(catalog?.[provider.providerId]?.[model.modelId]
            ? { catalog: catalog[provider.providerId]![model.modelId] }
            : {}),
          config: serializeRegistryModelConfig(model.config),
        }),
      ),
    ),
  });
}
