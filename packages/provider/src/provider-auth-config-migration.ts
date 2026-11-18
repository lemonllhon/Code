import {
  normalizeOAuthProviderId,
  normalizeProviderAuthChannelId,
} from "@lcode/shared/provider-auth-identity";
import {
  ModelConfigRules,
  OAuthAccountAccessConfig,
  ProviderConfig,
  ProviderConfigMap,
  type ProviderConfigRule,
} from "./config/index.js";
import type { ProviderConfigLayerUpdate } from "./config-service.js";

const legacyId = "oauth:agy-cli";
const canonicalId = normalizeOAuthProviderId(legacyId);
type SaveGenerations = Readonly<Record<string, string>>;
type ConfigLayer = ProviderConfigLayerUpdate & { readonly saveGenerations?: SaveGenerations };

/** 仅迁移已发布的 CLI 身份；同名自定义 API 的显式 access 是更强的身份依据。 */
export function normalizeProviderAuthConfig<T extends ConfigLayer>(input: T): T {
  const migrateLegacy = canMigrateLegacyProvider(input.providers);
  const needsProviderMigration = input.providers
    .rules()
    .some(
      (rule) =>
        (migrateLegacy && rule.providerId === legacyId) ||
        (rule.config.access?.type === "oauth-account" &&
          rule.config.access.channelId === "agy-cli"),
    );
  const needsReferenceMigration =
    migrateLegacy &&
    (input.providerOrder?.includes(legacyId) ||
      input.defaultModelSelection?.providerId === legacyId ||
      input.savedProviderId === legacyId ||
      input.saveGenerations?.[legacyId] !== undefined ||
      input.models.rules().some((rule) => "providerId" in rule && rule.providerId === legacyId));
  // 常规解析复用不可变快照；不为没有旧身份的大目录反复复制 Map 与所有模型规则。
  if (!needsProviderMigration && !needsReferenceMigration) return input;
  const providerId = (id: string) => (migrateLegacy ? normalizeOAuthProviderId(id) : id);
  const legacyRule = migrateLegacy ? input.providers.getRule(legacyId) : undefined;
  const otherRules = input.providers
    .rules()
    .filter((rule) => !legacyRule || rule.providerId !== legacyId)
    .map(normalizeRuleChannel);
  // 新 key 的显式值优先，旧规则只补齐缺省叶子；不能凭遍历顺序覆盖用户的新配置。
  const providers = legacyRule
    ? new ProviderConfigMap([{ ...normalizeRuleChannel(legacyRule), providerId: canonicalId }])
        .overlay(new ProviderConfigMap(otherRules))
        .reorder(input.providers.keys().map(providerId))
    : new ProviderConfigMap(otherRules);
  const canonicalModels = new Set(
    input.models
      .rules()
      .flatMap((rule) =>
        "providerId" in rule && rule.providerId === canonicalId ? [rule.modelId] : [],
      ),
  );
  const models = new ModelConfigRules(
    input.models.rules().flatMap((rule) => {
      if (!("providerId" in rule) || !migrateLegacy || rule.providerId !== legacyId) return [rule];
      // 新规则决定智能/手动模式；旧规则不能在重命名后又覆盖同一模型或形成双重模式。
      return canonicalModels.has(rule.modelId) ? [] : [{ ...rule, providerId: canonicalId }];
    }),
  );
  return Object.freeze({
    ...input,
    providers,
    models,
    ...(input.providerOrder === undefined
      ? {}
      : { providerOrder: [...new Set(input.providerOrder.map(providerId))] }),
    ...(input.defaultModelSelection === undefined
      ? {}
      : {
          defaultModelSelection: {
            ...input.defaultModelSelection,
            providerId: providerId(input.defaultModelSelection.providerId),
          },
        }),
    ...(input.savedProviderId === undefined
      ? {}
      : { savedProviderId: providerId(input.savedProviderId) }),
    ...(input.saveGenerations === undefined
      ? {}
      : {
          saveGenerations: normalizeProviderAuthSaveGenerations(input.saveGenerations, providers),
        }),
  });
}

/** sidecar 与配置读取使用相同身份投影；纯重命名不能制造新的鉴权保存代次。 */
export function normalizeProviderAuthSaveGenerations(
  generations: SaveGenerations,
  providers: ProviderConfigMap,
): SaveGenerations {
  if (!canMigrateLegacyProvider(providers) || generations[legacyId] === undefined)
    return generations;
  const { [legacyId]: legacyGeneration, ...rest } = generations;
  return Object.freeze({ [canonicalId]: legacyGeneration, ...rest });
}

function canMigrateLegacyProvider(providers: ProviderConfigMap): boolean {
  const access = providers.get(legacyId)?.access;
  return (
    !access ||
    (access.type === "oauth-account" &&
      normalizeProviderAuthChannelId(access.channelId) === "antigravity-cli")
  );
}

function normalizeRuleChannel(rule: ProviderConfigRule): ProviderConfigRule {
  const access = rule.config.access;
  if (access?.type !== "oauth-account") return rule;
  const channelId = normalizeProviderAuthChannelId(access.channelId);
  return channelId === access.channelId
    ? rule
    : {
        ...rule,
        config: new ProviderConfig({
          ...rule.config,
          access: new OAuthAccountAccessConfig({ ...access, channelId }),
        }),
      };
}
