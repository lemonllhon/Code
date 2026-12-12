import {
  resolveRegistryProviderId,
  validateModelSelectionOptions,
  type ModelSelection,
  type ProviderRegistryView,
} from "./registry.js";

export type InitialModelSelectionResolution =
  | {
      readonly source: "configured-default" | "registry-fallback";
      readonly selection: ModelSelection;
    }
  | { readonly source: "none" };

interface ModelSelectionCompletionView {
  readonly providers: readonly {
    readonly providerId: string;
    readonly models: readonly {
      readonly modelId: string;
      readonly legacyEnabledAsHigh?: true;
      readonly config: {
        readonly optionSpecs: {
          readonly reasoningLevel: { readonly values: readonly string[] };
          readonly speed?: { readonly values: readonly string[]; readonly defaultValue?: string };
        };
      };
    }[];
  }[];
}

export function resolveInitialModelSelection(input: {
  readonly configuredDefault?: ModelSelection;
  readonly registry: ProviderRegistryView;
}): InitialModelSelectionResolution {
  // 这里只构造 Host 的初始推荐，不解析已有会话意图。失效默认是可丢弃偏好，
  // 应继续按 Registry 顺序推荐；不能把历史选择留空的规则误用于新草稿初始化。
  if (input.configuredDefault) {
    const configured = resolveModelSelectionSpeed(input.registry, input.configuredDefault);
    if (isSelectable(input.registry, configured)) {
      return {
        source: "configured-default",
        selection: freezeSelection(configured),
      };
    }
  }

  // 仅用于全新草稿的 Host 初始推荐；历史未绑定状态不能进入这个初始化分支。
  for (const provider of input.registry.providers) {
    if (provider.config.visibility === "hidden") continue;
    for (const model of provider.models) {
      const selection = completeNewModelSelection(input.registry, {
        providerId: provider.providerId,
        modelId: model.modelId,
      });
      if (selection) return { source: "registry-fallback", selection: freezeSelection(selection) };
    }
  }
  return { source: "none" };
}

/** 为主动选模或新草稿初始化档位。已有选择由 resolveModelSelectionSpeed 解析。 */
export function completeNewModelSelection(
  registry: ModelSelectionCompletionView,
  selection: ModelSelection,
  defaults: { readonly speed?: "highest" } = {},
): ModelSelection | undefined {
  const providerId = resolveRegistryProviderId(registry, selection.providerId);
  const model = registry.providers
    .find((provider) => provider.providerId === providerId)
    ?.models.find((candidate) => candidate.modelId === selection.modelId);
  const reasoningLevel = model?.config.optionSpecs.reasoningLevel.values.at(-1);
  if (!model || !reasoningLevel) return undefined;
  const speedSpec = model.config.optionSpecs.speed;
  const recommended = speedSpec?.defaultValue;
  // 兼容快速档需要用户主动选择。仅当目录初始档仍在当前能力内时才使用它。
  const speed =
    defaults.speed === "highest"
      ? recommended && speedSpec?.values.includes(recommended)
        ? recommended
        : speedSpec?.values.at(-1)
      : speedSpec?.values[0];
  return {
    providerId,
    modelId: selection.modelId,
    options: { reasoningLevel, ...(speed ? { speed } : {}) },
  };
}

/** 只解析未来执行；统一使用目标速度能力，缺速可继承父选择，不支持则正常默认，不修改原意图。 */
export function resolveModelSelectionSpeed(
  registry: ModelSelectionCompletionView,
  selection: ModelSelection,
  parent?: ModelSelection,
): ModelSelection {
  const providerId = resolveRegistryProviderId(registry, selection.providerId);
  const model = registry.providers
    .find((provider) => provider.providerId === providerId)
    ?.models.find((model) => model.modelId === selection.modelId);
  if (!model) return selection;
  // 旧二档的 enabled 实际发送 high。只对 Registry 验证为同一请求的兼容档位恢复，保留历史原值。
  if (
    model.legacyEnabledAsHigh &&
    selection.options?.reasoningLevel === "enabled" &&
    !model.config.optionSpecs.reasoningLevel.values.includes("enabled") &&
    model.config.optionSpecs.reasoningLevel.values.includes("high")
  ) {
    selection = { ...selection, options: { ...selection.options, reasoningLevel: "high" } };
  }
  const values = model.config.optionSpecs.speed?.values;
  const requested = selection.options?.speed ?? parent?.options?.speed;
  // OAuth/API 使用不同名称；目录明确不支持的档位走正常默认，不把速度当成必选配置阻断任务。
  const aliases: Readonly<Record<string, string>> = {
    fast: "priority",
    priority: "fast",
    standard: "default",
    default: "standard",
  };
  const speed =
    requested && values?.includes(requested)
      ? requested
      : (values?.find((value) => value === aliases[requested ?? ""]) ??
        values?.find((value) => value === "standard" || value === "default") ??
        values?.[0]);
  if (speed === selection.options?.speed && providerId === selection.providerId) return selection;
  const options = { ...selection.options, ...(speed === undefined ? {} : { speed }) };
  if (speed === undefined) delete options.speed;
  return { ...selection, providerId, options };
}

/**
 * 规范化一份待提交的 Selection。
 * 思考缺失或失效时保留模型身份；速度由同一能力规则处理为受支持档位或正常默认。
 * 主动选模型另走 completion，实际执行仍校验完整选择。
 */
export function normalizeModelSelection(
  registry: ModelSelectionCompletionView,
  selection: ModelSelection,
): ModelSelection | undefined {
  const providerId = resolveRegistryProviderId(registry, selection.providerId);
  const model = registry.providers
    .find((provider) => provider.providerId === providerId)
    ?.models.find((candidate) => candidate.modelId === selection.modelId);
  if (!model) return undefined;
  const values = model.config.optionSpecs.reasoningLevel.values;
  const resolved = resolveModelSelectionSpeed(registry, selection);
  const reasoningLevel = resolved.options?.reasoningLevel;
  const reasoningValid = reasoningLevel !== undefined && values.includes(reasoningLevel);
  if (reasoningValid) return resolved;
  return {
    providerId,
    modelId: selection.modelId,
  };
}

function isSelectable(registry: ProviderRegistryView, selection: ModelSelection): boolean {
  const providerId = resolveRegistryProviderId(registry, selection.providerId);
  const provider = registry.providers.find((candidate) => candidate.providerId === providerId);
  if (provider?.config.visibility === "hidden") return false;
  const model = provider?.models.find((candidate) => candidate.modelId === selection.modelId);
  if (!model) return false;
  return validateModelSelectionOptions(model, selection).ok;
}

function freezeSelection(selection: ModelSelection): ModelSelection {
  return Object.freeze({
    providerId: selection.providerId,
    modelId: selection.modelId,
    ...(selection.options ? { options: Object.freeze({ ...selection.options }) } : {}),
  });
}
