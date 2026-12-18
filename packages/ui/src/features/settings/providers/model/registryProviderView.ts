import {
  LCODE_MODEL_REASONING_SEPARATOR,
  resolveModelProviderFamilyLabelByProviderId,
} from "@lcode/shared";
import type { ModelSelectionView } from "@lcode/services";

const INTERNAL_PROVIDER_ID_PREFIX_PATTERN = /^(?:oauth|custom|builtin):/iu;
const UUID_PROVIDER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * 识别内部机器/插件/UUID 供应商 ID：目录尚未水合或历史供应商已移除时，
 * 这类标识不得直接渲染到用户界面（避免出现 `oauth:plugin-lemon-codex` 等内部插件名）。
 */
export function isInternalProviderIdentifier(providerId: string): boolean {
  const trimmed = providerId.trim();
  if (!trimmed) return false;
  return (
    INTERNAL_PROVIDER_ID_PREFIX_PATTERN.test(trimmed) || UUID_PROVIDER_ID_PATTERN.test(trimmed)
  );
}

export function resolveProviderLabel(
  providerId: string | undefined,
  registryView: ModelSelectionView | null | undefined,
): string {
  const normalizedId = providerId?.trim() ?? "";
  if (!normalizedId) return "";
  const familyLabel = resolveModelProviderFamilyLabelByProviderId(normalizedId);
  if (familyLabel) {
    return familyLabel;
  }
  const registryProvider = registryView?.providers.find(
    (provider) => provider.providerId === normalizedId,
  );
  const configuredName = registryProvider?.providerName?.trim();
  if (configuredName && !isInternalProviderIdentifier(configuredName)) {
    return configuredName;
  }
  return isInternalProviderIdentifier(normalizedId) ? "" : normalizedId;
}

export function resolveModelDisplayLabel(
  providerId: string | undefined,
  modelId: string | undefined,
  registryView: ModelSelectionView | null | undefined,
): string {
  const normalizedModelId = modelId?.trim() ?? "";
  if (!normalizedModelId) return "";
  const normalizedProviderId = providerId?.trim() ?? "";
  if (normalizedProviderId && registryView) {
    const registryProvider = registryView.providers.find(
      (provider) => provider.providerId === normalizedProviderId,
    );
    const matchedModel = registryProvider?.models.find(
      (model) => model.modelId === normalizedModelId,
    );
    const catalogName = matchedModel?.catalog?.name?.trim();
    if (catalogName) {
      return catalogName;
    }
  }
  return normalizedModelId;
}

/**
 * 将结构化模型选择格式化为「供应商显示名/模型显示名」（如 `Lemon Codex/GPT-6.2-Astra`）。
 * 当目录尚未就绪或内部插件供应商已被移除时，仅退回模型名而不暴露 `oauth:plugin-*` 等内部前缀。
 */
export function formatFriendlyProviderModelDisplay(
  selection: { providerId?: string; modelId?: string },
  registryView: ModelSelectionView | null | undefined,
): string {
  const modelLabel = resolveModelDisplayLabel(
    selection.providerId,
    selection.modelId,
    registryView,
  );
  if (!modelLabel) return "";
  const providerLabel = resolveProviderLabel(selection.providerId, registryView);
  return providerLabel ? `${providerLabel}/${modelLabel}` : modelLabel;
}

/**
 * 将运行时协议中的规范模型串 `providerId/modelId[$reasoningLevel]` 解析为用户可读的「供应商显示名/模型显示名」。
 * 支持含 `/` 的模型 ID（如 OpenRouter `custom:id/anthropic/claude-sonnet-4`），仅按首个 `/` 切分 providerId。
 */
export function formatCanonicalSubagentModelDisplay(
  canonicalModel: string | undefined,
  registryView: ModelSelectionView | null | undefined,
): string {
  const trimmed = canonicalModel?.trim() ?? "";
  if (!trimmed) return "";
  const stripReasoningSuffix = (rawModel: string): string => {
    const separatorIndex = rawModel.indexOf(LCODE_MODEL_REASONING_SEPARATOR);
    return separatorIndex > 0 ? rawModel.slice(0, separatorIndex).trim() : rawModel.trim();
  };
  const providerSeparatorIndex = trimmed.indexOf("/");
  if (providerSeparatorIndex <= 0) {
    return stripReasoningSuffix(trimmed);
  }
  const providerId = trimmed.slice(0, providerSeparatorIndex).trim();
  const modelId = stripReasoningSuffix(trimmed.slice(providerSeparatorIndex + 1));
  if (!modelId) {
    return resolveProviderLabel(providerId, registryView);
  }
  return formatFriendlyProviderModelDisplay({ providerId, modelId }, registryView);
}

export function resolveProviderBaseURL(
  providerId: string | undefined,
  registryView: ModelSelectionView | null,
): string | undefined {
  const normalizedId = providerId?.trim() ?? "";
  if (!normalizedId) return undefined;
  const registryProvider = registryView?.providers.find(
    (provider) => provider.providerId === normalizedId,
  );
  if (registryProvider) {
    return registryProvider.config.api?.baseUrl?.trim() || undefined;
  }
  return undefined;
}
