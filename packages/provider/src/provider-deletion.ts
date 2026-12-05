import type { ModelSelection } from "@lcode/shared/model-selection";
import { normalizeOAuthProviderId } from "@lcode/shared/provider-auth-identity";
import type {
  ModelConfigRules,
  ProviderConfigMap,
  ProviderConfigRule,
  ProviderId,
} from "./config/index.js";
import type { ProviderConfigSnapshot } from "./sources.js";

/** 判断候选 providerId 是否与目标 ID 相同，或归一化后属于同一 OAuth 渠道。 */
export function matchesProviderIdOrOAuthAlias(
  candidate: string,
  targetProviderId: ProviderId,
): boolean {
  return (
    candidate === targetProviderId ||
    normalizeOAuthProviderId(candidate) === normalizeOAuthProviderId(targetProviderId)
  );
}

/**
 * 判断个人配置中的规则是否为已失去账号源的孤立 OAuth 覆盖。
 *
 * 根因：OAuth 供应商由账号池动态注入 `effectiveBuiltinProviders`；用户保存代理、路由或
 * 模型覆盖后，`personalProviders` 中会保留仅有稀疏字段（无 `group`/`access`/`api`）的规则。
 * 当该渠道最后一个账号被删除后，若继续将该稀疏规则叠加进 `effectiveProviders`，会生成损坏的
 * 幽灵供应商 `oauth:<channelId>`，并在 UI 中切换为残缺的 API 表单。
 * 修复依据：未出现在 `effectiveBuiltinProviders` 且不声明独立非 OAuth `access` 的 `oauth:*`
 * 个人覆盖不参与最终投影；若历史配置显式声明了非 OAuth `access`（如 `api-key`）则继续保留。
 */
export function isOrphanOAuthPersonalRule(
  rule: ProviderConfigRule,
  effectiveBuiltinProviders: ProviderConfigMap,
): boolean {
  if (effectiveBuiltinProviders.has(rule.providerId)) return false;
  if (!rule.providerId.startsWith("oauth:")) return false;
  return !rule.config.access || rule.config.access.type === "oauth-account";
}

/** 过滤已移除的旧 HTTP 渠道与已失去账号源的孤立 oauth:* 稀疏个人覆盖。 */
export function shouldDropEffectiveProviderRule(
  rule: ProviderConfigRule,
  effectiveBuiltinProviders: ProviderConfigMap,
): boolean {
  if (isOrphanOAuthPersonalRule(rule, effectiveBuiltinProviders)) return true;
  return (
    rule.config.access?.type === "oauth-account" && rule.config.access.channelId === "antigravity"
  );
}

/**
 * 计算删除指定供应商后的默认模型选择。
 *
 * 根因：`ProviderConfigService.deletePersonalProvider` 原先无条件保留 `defaultModelSelection`，
 * 当默认模型正指向被删供应商（含 `oauth:agy-cli` / `oauth:antigravity-cli` 历史别名）时，
 * 远端 Provisioning 校验 `registry.validateSelection` 会抛出 `LCODE_PROVISIONING_DEFAULT_UNAVAILABLE`
 * 并回滚删除。
 * 修复依据：仅当默认模型选择匹配被删供应商时清空，指向其他供应商时原样保留。
 */
export function nextDefaultModelSelectionAfterProviderDelete(
  current: ModelSelection | undefined,
  deletedProviderId: ProviderId,
): ModelSelection | undefined {
  if (!current) return undefined;
  return matchesProviderIdOrOAuthAlias(current.providerId, deletedProviderId) ? undefined : current;
}

/** 计算删除指定供应商（含历史 OAuth 别名）后的 personal layer 更新内容。 */
export function buildDeletedPersonalProviderUpdate(
  current: {
    readonly providers: ProviderConfigMap;
    readonly models: ModelConfigRules;
    readonly providerOrder?: readonly ProviderId[];
    readonly defaultModelSelection?: ModelSelection;
  },
  providerId: ProviderId,
): {
  providers: ProviderConfigMap;
  models: ModelConfigRules;
  providerOrder?: readonly ProviderId[];
  defaultModelSelection?: ModelSelection;
  savedProviderId: ProviderId;
} {
  let providers = current.providers.delete(providerId);
  for (const existingId of current.providers.keys()) {
    if (existingId !== providerId && matchesProviderIdOrOAuthAlias(existingId, providerId)) {
      providers = providers.delete(existingId);
    }
  }
  let models = current.models.deleteExactForProvider(providerId);
  for (const rule of current.models.rules()) {
    if (
      "providerId" in rule &&
      rule.providerId !== providerId &&
      matchesProviderIdOrOAuthAlias(rule.providerId, providerId)
    ) {
      models = models.deleteExactForProvider(rule.providerId);
    }
  }
  return {
    providers,
    models,
    providerOrder: current.providerOrder?.filter(
      (candidate) => !matchesProviderIdOrOAuthAlias(candidate, providerId),
    ),
    defaultModelSelection: nextDefaultModelSelectionAfterProviderDelete(
      current.defaultModelSelection,
      providerId,
    ),
    savedProviderId: providerId,
  };
}

/** 检查 Personal 配置快照中是否存在指定供应商（含规范化 OAuth 别名）的任意持久化状态。 */
export function hasPersonalProviderState(
  snapshot: Pick<
    ProviderConfigSnapshot,
    | "personalProviders"
    | "personalModels"
    | "personalProviderOrder"
    | "personalDefaultModelSelection"
  >,
  providerId: ProviderId,
): boolean {
  const matches = (candidate: string) => matchesProviderIdOrOAuthAlias(candidate, providerId);
  if (snapshot.personalProviders.keys().some(matches)) return true;
  if (snapshot.personalProviderOrder?.some(matches)) return true;
  if (
    snapshot.personalDefaultModelSelection &&
    matches(snapshot.personalDefaultModelSelection.providerId)
  )
    return true;
  return snapshot.personalModels
    .rules()
    .some((rule) => "providerId" in rule && matches(rule.providerId));
}
