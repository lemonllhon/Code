import { z } from "zod";

export const DEFAULT_CONTEXT_WORKING_TOKENS = 192_000;
const tokenTarget = z.number().int().min(8_192).max(8_000_000);
export const contextPolicySchema = z
  .object({
    mode: z.enum(["auto", "custom", "capacity"]).optional(),
    targetTokens: tokenTarget.optional(),
    enabled: z.boolean().optional(),
    background: z.boolean().optional(),
    native: z.enum(["auto", "generic"]).optional(),
  })
  .strict();

/** 自定义表达式只接受有界简单模式；不允许回溯引用、环视或量化分组。 */
export function isSafePrivacyPattern(value: string): boolean {
  if (!value || value.length > 256 || /\\[1-9]|[()|+*]/u.test(value)) return false;
  const repeats = value.match(/(?<!\\)\{\d+(?:,\d+)?\}|(?<!\\)\?/gu) ?? [];
  if (
    repeats.length > 1 ||
    repeats.some((v) => Math.max(...(v.match(/\d+/gu) ?? ["1"]).map(Number)) > 4096)
  )
    return false;
  try {
    new RegExp(value, "giu");
    return true;
  } catch {
    return false;
  }
}
export const privacyRuleSchema = z
  .object({
    id: z.string().min(1).max(80),
    pattern: z.string().refine(isSafePrivacyPattern, "Unsupported privacy pattern"),
    action: z.enum(["mask", "block"]).default("mask"),
  })
  .strict();
const values = z.array(z.string().trim().min(1).max(256)).max(200);
export const privacyPolicySchema = z
  .object({
    secrets: z.boolean().optional(),
    emails: z.boolean().optional(),
    phones: z.boolean().optional(),
    media: z.enum(["allow", "block", "guide"]).optional(),
    words: values.optional(),
    wordsWhole: z.boolean().optional(),
    wordsAnyCase: z.boolean().optional(),
    allow: values.optional(),
    rules: z.array(privacyRuleSchema).max(20).optional(),
  })
  .strict();
const providerExecutionPolicyOverrideSchema = z
  .object({
    context: contextPolicySchema.optional(),
    privacy: privacyPolicySchema.optional(),
  })
  .strict();
export const providerExecutionPolicySchema = z
  .object({
    context: contextPolicySchema.optional(),
    privacy: privacyPolicySchema.optional(),
    // 供应商覆盖只细化全局默认；空对象表示恢复继承，由设置写队列删除。
    providers: z
      .record(z.string().trim().min(1).max(200), providerExecutionPolicyOverrideSchema)
      .optional(),
  })
  .strict();
export type ProviderExecutionPolicy = z.infer<typeof providerExecutionPolicySchema>;
export type ProviderExecutionPolicyOverride = z.infer<typeof providerExecutionPolicyOverrideSchema>;
export type PrivacyPolicy = z.infer<typeof privacyPolicySchema>;
export type ContextPolicy = z.infer<typeof contextPolicySchema>;
export const DEFAULT_PROVIDER_EXECUTION_POLICY = {
  context: {
    mode: "auto",
    targetTokens: DEFAULT_CONTEXT_WORKING_TOKENS,
    enabled: true,
    background: true,
    native: "auto",
  },
  privacy: {
    secrets: true,
    emails: false,
    phones: false,
    media: "allow",
    words: [],
    wordsWhole: true,
    wordsAnyCase: false,
    allow: [],
    rules: [],
  },
} satisfies { context: Required<ContextPolicy>; privacy: Required<PrivacyPolicy> };
export type EffectiveProviderExecutionPolicy = {
  context: Required<ContextPolicy>;
  privacy: Required<PrivacyPolicy>;
};

/** 全局默认策略；模型容量、输出预算和账号状态继续由原 owner 提供。 */
export function resolveProviderExecutionPolicy(
  raw?: ProviderExecutionPolicy | null,
): EffectiveProviderExecutionPolicy {
  const policy = providerExecutionPolicySchema.parse(raw ?? {});
  return {
    context: { ...DEFAULT_PROVIDER_EXECUTION_POLICY.context, ...policy.context },
    privacy: { ...DEFAULT_PROVIDER_EXECUTION_POLICY.privacy, ...policy.privacy },
  };
}

/**
 * 执行时按实际供应商合并全局默认与覆盖。
 * 只按分组覆盖：自定义 context 不影响 privacy，反之亦然。
 */
export function resolveProviderExecutionPolicyForProvider(
  raw: ProviderExecutionPolicy | null | undefined,
  providerId: string | null | undefined,
): EffectiveProviderExecutionPolicy {
  const policy = providerExecutionPolicySchema.parse(raw ?? {});
  const override = providerId ? policy.providers?.[providerId] : undefined;
  if (!override) return resolveProviderExecutionPolicy(policy);
  return resolveProviderExecutionPolicy({
    context: { ...policy.context, ...override.context },
    privacy: { ...policy.privacy, ...override.privacy },
  });
}

export const executionPolicyObservationSchema = z
  .object({
    revision: z.string().regex(/^[a-f0-9]{64}$/u),
    maskedValues: z.number().int().nonnegative(),
    maskedPlaces: z.number().int().nonnegative(),
    maskingMs: z.number().nonnegative(),
    inputBytes: z.number().int().nonnegative(),
    sentBytes: z.number().int().nonnegative(),
    portableReasoningBlocks: z.number().int().nonnegative().optional(),
  })
  .strict();
export type ExecutionPolicyObservation = z.infer<typeof executionPolicyObservationSchema>;
export const contextPolicyObservationSchema = z
  .object({
    enabled: z.boolean().optional(),
    thresholdTokens: z.number().finite().nonnegative(),
    workingTargetTokens: z.number().finite().nonnegative(),
  })
  .strict();
