import { isApiKeyAccess, type ProviderApiKey, type ProviderApiType } from "@lcode/provider";
import {
  getProviderFormLabel,
  type ProviderSettingsFormProvider,
} from "@/features/settings/providers/model/providerSettingsFormTypes.js";

export interface ProviderDraftValues {
  nameValue: string;
  apiFormat: ProviderApiType;
  baseUrlValue: string;
  apiKeyValue: string;
  headers?: Readonly<Record<string, string>>;
}

export function sameProviderHeaders(
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>> = {},
): boolean {
  const entries = Object.entries(left);
  return (
    entries.length === Object.keys(right).length &&
    entries.every(([name, value]) => Object.hasOwn(right, name) && right[name] === value)
  );
}

export function applyProviderApiKeysToDraft(
  provider: ProviderSettingsFormProvider,
  apiKeys: readonly ProviderApiKey[],
): ProviderSettingsFormProvider {
  const effectiveAccess = provider.config.access;
  if (!isApiKeyAccess(effectiveAccess)) throw new Error("当前供应商不使用 API Key");
  const personalAccess = isApiKeyAccess(provider.personalConfig.access)
    ? provider.personalConfig.access
    : { type: effectiveAccess.type };
  const primaryApiKey = apiKeys.find((key) => key.enabled !== false)?.apiKey ?? null;
  const nextApiKeys = [...apiKeys];

  return {
    ...provider,
    config: {
      ...provider.config,
      access: { ...effectiveAccess, apiKey: primaryApiKey, apiKeys: nextApiKeys },
    },
    personalConfig: {
      ...provider.personalConfig,
      // 修复：Key 管理只修改个人 Access 的 Key 字段，不能把继承字段整对象物化进个人层。
      access: {
        ...personalAccess,
        type: effectiveAccess.type,
        apiKey: primaryApiKey,
        apiKeys: nextApiKeys,
      },
    },
  };
}

function normalizeConfiguredBaseUrl(value: string): string {
  const normalized = value.trim().replace(/\/+$/, "");
  if (!normalized) return "";

  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return normalized;
    const marker = `${parsed.protocol}//${parsed.host}`;
    const duplicateIndex = normalized.indexOf(marker, marker.length);
    if (duplicateIndex < 0) return normalized;
    const firstUrl = normalized.slice(0, duplicateIndex).replace(/\/+$/, "");
    const secondUrl = normalized.slice(duplicateIndex).replace(/\/+$/, "");
    // 旧设置页曾把完整 Base URL 再作为 path 拼接；仅折叠两段完全相同的安全形态。
    return firstUrl === secondUrl ? firstUrl : normalized;
  } catch {
    return normalized;
  }
}

export function resolvePendingProviderDraftSave({
  provider,
  draft,
  readOnlyEndpoints,
  nameConfirmed = false,
}: {
  provider: ProviderSettingsFormProvider;
  draft: ProviderDraftValues;
  readOnlyEndpoints?: boolean;
  nameConfirmed?: boolean;
  now: () => number;
}): ProviderSettingsFormProvider | null {
  const label = draft.nameValue.trim();
  const baseURL = normalizeConfiguredBaseUrl(draft.baseUrlValue);
  // ID 和默认协议只用于空配置的表单展示，不是用户覆盖；脏检查与表单初始化必须同源。
  // 名称只在 Enter/失焦确认；连接的闲时保存、测试和卸载不能夹带未确认的名称。
  const labelChanged = nameConfirmed && label !== getProviderFormLabel(provider);
  const typeChanged =
    !readOnlyEndpoints && draft.apiFormat !== (provider.config.api?.type ?? "anthropic-messages");
  const urlChanged = !readOnlyEndpoints && baseURL !== (provider.config.api?.baseUrl ?? "");
  const keyChanged =
    isApiKeyAccess(provider.config.access) &&
    draft.apiKeyValue !== (provider.config.access.apiKey ?? "");
  const headersChanged =
    !readOnlyEndpoints &&
    isApiKeyAccess(provider.config.access) &&
    draft.headers !== undefined &&
    !sameProviderHeaders(draft.headers, provider.config.api?.headers ?? undefined);
  const apiChanged = typeChanged || urlChanged || headersChanged;
  if (!labelChanged && !apiChanged && !keyChanged) return null;

  // 只应用明确修改的叶子，避免普通连接编辑改写请求头或把继承字段物化。
  const apiChanges = {
    ...(typeChanged || (urlChanged && !provider.config.api?.type) ? { type: draft.apiFormat } : {}),
    ...(urlChanged ? { baseUrl: baseURL || undefined } : {}),
    ...(headersChanged ? { headers: draft.headers } : {}),
  };
  const api = apiChanged ? { ...provider.config.api, ...apiChanges } : provider.config.api;
  const access =
    keyChanged && isApiKeyAccess(provider.config.access)
      ? { ...provider.config.access, apiKey: draft.apiKeyValue }
      : provider.config.access;
  const config = {
    ...provider.config,
    access,
    api,
  };

  const personalConfig = {
    ...provider.personalConfig,
    ...(keyChanged && isApiKeyAccess(provider.config.access)
      ? {
          access: {
            ...(isApiKeyAccess(provider.personalConfig.access)
              ? provider.personalConfig.access
              : {}),
            type: provider.config.access.type,
            apiKey: draft.apiKeyValue,
            // 修复：旧版主 Key 草稿与多 Key 列表属于同一事实，局部保存不能丢掉列表。
            ...(provider.config.access.apiKeys == null
              ? {}
              : { apiKeys: [...provider.config.access.apiKeys] }),
          },
        }
      : {}),
    ...(apiChanged ? { api: { ...provider.personalConfig.api, ...apiChanges } } : {}),
  };

  // 上面已逐字段判断修改；不要为端点/名称编辑再次序列化整份十万 Key 配置。
  return {
    ...provider,
    ...(labelChanged ? { providerName: label || null, providerNameUpdate: label || null } : {}),
    config,
    personalConfig,
  };
}
