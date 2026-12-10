import {
  isLCodeAgentProvider,
  listPromptPlans,
  type LCodeProvider,
  type PromptLibrary,
} from "@lcode/shared";
import { isGptImageModelId } from "@lcode/shared/model-config";
import { isApiKeyAccess } from "@lcode/provider";
import type { ModelSelectionView } from "@lcode/services";
import type { ModelSelectGroup } from "@/features/composer/ModelConfigSelect.js";
import { decodeCustomModelValue, encodeCustomModelValue } from "./lcodeCustomModelValue.js";
import { shouldShowModelVisionBadge } from "./modelVisionBadge.js";

export interface ModelProviderGroupLabelOptions {
  apiKeyLabel?: string;
  apiKeyBadgeLabel?: string;
  imageGenerationLabel?: string;
  promptBoundModelValues?: ReadonlySet<string>;
}

export function getPromptBoundModelValues(library: PromptLibrary | undefined, projectKey: string) {
  if (!library) return undefined;
  return new Set(
    listPromptPlans(library, projectKey).map(({ selection }) =>
      encodeCustomModelValue(selection.providerId, selection.modelId),
    ),
  );
}

function supportsRegistryApiFormat(
  selectedProvider: LCodeProvider,
  apiFormat: string | null | undefined,
): boolean {
  if (!apiFormat) return false;
  // 仅剩 glm（LCode Agent）provider；三方 CLI 的 api format 差异已随 provider 下线。
  return isLCodeAgentProvider(selectedProvider);
}

export function buildRegistryModelSelectGroups(
  selectedProvider: LCodeProvider,
  view: ModelSelectionView,
  labels: ModelProviderGroupLabelOptions = {},
): ModelSelectGroup[] {
  return view.providers.flatMap((provider) => {
    if (
      provider.config.access?.type === "zhipu-account" ||
      !supportsRegistryApiFormat(selectedProvider, provider.config.api?.type)
    ) {
      return [];
    }
    const apiType = provider.config.api?.type;
    const imageLabel =
      isApiKeyAccess(provider.config.access) &&
      (apiType === "openai-responses" || apiType === "openai-chat-completions")
        ? labels.imageGenerationLabel
        : undefined;
    return [
      {
        key: `registry-provider:${provider.providerId}`,
        providerId: provider.providerId,
        label: provider.providerName?.trim() || provider.providerId,
        items: provider.models.map(({ modelId, config, catalog }) => {
          const value = encodeCustomModelValue(provider.providerId, modelId);
          return {
            key: `registry-provider:${provider.providerId}:${modelId}`,
            value,
            name:
              imageLabel && isGptImageModelId(modelId)
                ? `${imageLabel} · ${catalog?.name || modelId}`
                : catalog?.name || modelId,
            modelId,
            ...(labels.promptBoundModelValues?.has(value) ? { hasPromptBinding: true } : {}),
            ...(catalog?.billing ? { billing: catalog.billing } : {}),
            ...(shouldShowModelVisionBadge(
              modelId,
              config.properties?.inputFormat?.supportsImage,
              provider.config.access,
            )
              ? { supportsVisionInput: true }
              : {}),
          };
        }),
      },
    ];
  });
}

export function resolveModelDisplayName(
  modelGroups: readonly ModelSelectGroup[],
  value: string,
): string | null {
  for (const group of modelGroups) {
    const matched = group.items.find((item) => item.value === value);
    if (matched) return matched.name;
  }

  return decodeCustomModelValue(value)?.modelName ?? null;
}
