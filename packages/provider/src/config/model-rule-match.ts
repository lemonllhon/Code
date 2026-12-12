import type { ModelConfigRule, ModelConfigRuleResolutionInput } from "./model-config.js";

export type ExactModelConfigRule = Extract<
  ModelConfigRule,
  { type: "provider-model" | "manual-provider-model" }
>;

export function isExactModelRule(rule: ModelConfigRule): rule is ExactModelConfigRule {
  return rule.type === "provider-model" || rule.type === "manual-provider-model";
}

export type ReasoningRuleSource = "global" | "protocol" | "family" | "model" | "site" | "provider";

export function reasoningSource(rule: ModelConfigRule): ReasoningRuleSource {
  switch (rule.type) {
    case "manual-provider-model":
    case "provider-model":
      return "provider";
    case "provider-site":
      return "site";
    case "template-model":
      return "model";
    default:
      if (rule.modelMatch === ".*") return rule.type === "model-api" ? "protocol" : "global";
      // 普通模型 ID、转义点号和单字符点号类均为精确匹配，其他正则按家族处理。
      return /^[\w:/-]+(?:(?:\\\.|\[\.\])[\w:/-]+)*$/u.test(rule.modelMatch) ? "model" : "family";
  }
}

export const reasoningPriority = {
  global: 0,
  protocol: 1,
  family: 2,
  model: 3,
  site: 4,
  provider: 5,
};

export function matchesModelConfigRule(
  rule: ModelConfigRule,
  input: ModelConfigRuleResolutionInput,
  baseUrl?: string,
): boolean {
  if (isExactModelRule(rule))
    return rule.providerId === input.providerId && rule.modelId === input.modelId;
  if (rule.type === "template-model")
    return rule.templateId === input.templateId && rule.modelId === input.modelId;
  if (!matchesRule(rule.modelMatch, input.modelId, true)) return false;
  if (
    rule.type !== "model" &&
    rule.apiTypeMatch !== undefined &&
    (input.apiType == null || !matchesRule(rule.apiTypeMatch, input.apiType))
  )
    return false;
  return (
    rule.type !== "provider-site" ||
    (baseUrl !== undefined && matchesRule(rule.baseUrlMatch, baseUrl))
  );
}

function matchesRule(pattern: string, value: string, ignoreCase = false): boolean {
  return new RegExp(`^(?:${pattern})$`, ignoreCase ? "i" : undefined).test(value);
}

export function normalizeBaseURLForRuleMatch(value: string): string | undefined {
  try {
    // Host 大小写、默认端口和尾部斜杠不应改变配置命中；URL parser 会保留 path/query 大小写。
    const parsed = new URL(value);
    const suffix = `${parsed.search}${parsed.hash}`;
    const serialized = parsed.toString();
    const endpoint = suffix.length === 0 ? serialized : serialized.slice(0, -suffix.length);
    return `${endpoint.replace(/\/+$/, "")}${suffix}`;
  } catch {
    return undefined;
  }
}
