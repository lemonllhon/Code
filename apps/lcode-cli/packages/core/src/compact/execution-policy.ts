import type { Model } from "@lcode/contracts";
import { DEFAULT_CONTEXT_WORKING_TOKENS } from "@lcode/shared/provider-execution-policy";
import type { AutoCompactPolicyConfig } from "./policy.js";

/** 三种用户目标都只影响工作预算；硬窗口、输出预留和保护集仍由原策略决定。 */
export function resolveModelCompactConfig(
  config: AutoCompactPolicyConfig | undefined,
  model: Model,
): AutoCompactPolicyConfig {
  const policy = model.executionPolicy?.context;
  if (!policy) return { ...config };
  return {
    ...config,
    enabled: config?.enabled !== false && policy.enabled,
    workingContextTokens:
      policy.mode === "capacity"
        ? model.properties.contextWindow
        : policy.mode === "custom"
          ? policy.targetTokens
          : DEFAULT_CONTEXT_WORKING_TOKENS,
  };
}
