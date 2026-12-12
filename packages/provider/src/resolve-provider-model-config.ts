import type { ReasoningRuleSource } from "./config/model-rule-match.js";
import { inspectReasoningMap } from "@lcode/shared/model-config";
import { ModelConfig, type ModelConfigRules } from "./config/model-config.js";
import type { ProviderConfig, ProviderConfigRule } from "./config/index.js";

const compatibleSpeed = ModelConfig.fromData({
  optionSpecs: {
    speed: {
      defaultValue: "default",
      values: ["default", "fast"],
      map: '{"service_tier": speed == "fast" ? "priority" : null}',
    },
  },
});

type ModelProvider = Pick<ProviderConfigRule, "providerId" | "templateId"> & {
  config: ProviderConfig;
};
export type ReasoningSource =
  | ReasoningRuleSource
  | "openai-responses"
  | "openai-chat-completions"
  | "anthropic-messages";
const openAILevels = ["disabled", "low", "medium", "high", "xhigh"];
const adaptiveLevels = ["disabled", "low", "medium", "high"];

function protocolReasoning(
  provider: ModelProvider,
  modelId: string,
  resolved: ReturnType<ModelConfigRules["resolveWithReasoning"]>,
) {
  const { config, valuesSource, mapSource } = resolved;
  const api = provider.config.api?.type;
  const spec = config.optionSpecs?.reasoningLevel;
  if (
    provider.config.access?.type !== "api-key" ||
    provider.config.group !== "standard-personal" ||
    (valuesSource && valuesSource !== "global") ||
    (mapSource !== "protocol" && mapSource !== "global") ||
    !spec?.map ||
    spec.values === null
  )
    return;
  const isChat = api === "openai-chat-completions" && /(?:^|\/)gpt-[56](?:[.:-]|$)/iu.test(modelId);
  const adaptive =
    api === "anthropic-messages" &&
    /(?:^|\/)claude-(?:opus-4[.-][678]|sonnet-4[.-]6)(?:-|$)/iu.test(modelId);
  if (!api || (api !== "openai-responses" && !isChat && !adaptive)) return;
  const levels = adaptive ? adaptiveLevels : openAILevels;
  const binary =
    spec.values?.length === 2 &&
    spec.values.includes("enabled") &&
    spec.values.includes("disabled");
  if (spec.values && !binary && !spec.values.includes("high")) return;
  // 旧目录可能只支持布尔映射。只有真实请求字段能区分每一档时才能展开，不能只改菜单。
  const patches = inspectReasoningMap(spec.map, [...levels, "enabled"]);
  if (!patches) return;
  for (const level of levels) {
    const patch = patches.get(level)!;
    const nested = patch[adaptive ? "output_config" : "reasoning"];
    const effort = isChat
      ? patch.reasoning_effort
      : nested && typeof nested === "object" && "effort" in nested
        ? nested.effort
        : undefined;
    if (adaptive && level === "disabled") {
      const thinking = patch.thinking;
      if (
        !thinking ||
        typeof thinking !== "object" ||
        !("type" in thinking) ||
        thinking.type !== "disabled"
      )
        return;
    } else if (effort !== (level === "disabled" ? "none" : level)) return;
  }
  const expand = binary || spec.values === undefined;
  return {
    levels: expand ? levels : undefined,
    source: expand ? api : valuesSource,
    legacyEnabledAsHigh:
      JSON.stringify(patches.get("enabled")) === JSON.stringify(patches.get("high")),
  };
}

export function resolveProviderModelConfig(
  rules: ModelConfigRules,
  provider: ModelProvider,
  modelId: string,
): ModelConfig {
  return resolveProviderModel(rules, provider, modelId).config;
}

export function resolveProviderModel(
  rules: ModelConfigRules,
  provider: ModelProvider,
  modelId: string,
): { config: ModelConfig; reasoningSource?: ReasoningSource; legacyEnabledAsHigh?: true } {
  const { providerId, templateId, config } = provider;
  const apiType = config.api?.type;
  const resolution = rules.resolveWithReasoning({
    providerId,
    templateId,
    modelId,
    apiType,
    baseUrl: config.api?.baseUrl,
  });
  const compatibility = protocolReasoning(provider, modelId, resolution);
  const resolved = compatibility?.levels
    ? resolution.config.overlay(
        ModelConfig.fromData({ optionSpecs: { reasoningLevel: { values: compatibility.levels } } }),
      )
    : resolution.config;
  const metadata = {
    reasoningSource: compatibility?.source ?? resolution.valuesSource,
    ...(compatibility?.legacyEnabledAsHigh ? { legacyEnabledAsHigh: true as const } : {}),
  };
  // Active 版本可高于随包配置且完全没有速度规则。为旧个人模型补回协议兼容档位，显式 null 仍关闭。
  if (
    resolved.optionSpecs?.speed !== undefined ||
    templateId ||
    config.group !== "standard-personal" ||
    config.access?.type !== "api-key" ||
    (apiType !== "openai-chat-completions" && apiType !== "openai-responses")
  )
    return { config: resolved, ...metadata };
  return { config: resolved.overlay(compatibleSpeed), ...metadata };
}
