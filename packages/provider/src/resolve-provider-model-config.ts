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

export function resolveProviderModelConfig(
  rules: ModelConfigRules,
  provider: Pick<ProviderConfigRule, "providerId" | "templateId"> & { config: ProviderConfig },
  modelId: string,
): ModelConfig {
  const { providerId, templateId, config } = provider;
  const apiType = config.api?.type;
  const resolved = rules.resolve({
    providerId,
    templateId,
    modelId,
    apiType,
    baseUrl: config.api?.baseUrl,
  });
  // Active 版本可高于随包配置且完全没有速度规则。为旧个人模型补回协议兼容档位，显式 null 仍关闭。
  if (
    resolved.optionSpecs?.speed !== undefined ||
    templateId ||
    config.group !== "standard-personal" ||
    config.access?.type !== "api-key" ||
    (apiType !== "openai-chat-completions" && apiType !== "openai-responses")
  )
    return resolved;
  return resolved.overlay(compatibleSpeed);
}
