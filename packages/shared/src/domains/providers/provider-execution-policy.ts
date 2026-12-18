import { z } from "zod";
import { normalizeOcrMirrorBaseUrl } from "./privacy-ocr-manifest.js";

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
    /** 中国大陆确定性 PII 规则集（身份证/信用代码/车牌/固话/中文邮箱），默认关闭。 */
    cnPii: z.boolean().optional(),
    media: z.enum(["allow", "redact", "block", "guide"]).optional(),
    redactUnreadAction: z.enum(["block", "guide", "allow"]).optional(),
    ocrEngine: z.enum(["auto", "system", "ppocr"]).optional(),
    ocrMirrorUrl: z
      .string()
      .trim()
      .max(512)
      .refine((v) => !v || Boolean(normalizeOcrMirrorBaseUrl(v)), "Unsupported OCR mirror URL")
      .optional(),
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
} satisfies {
  context: Required<ContextPolicy>;
  privacy: Omit<
    Required<PrivacyPolicy>,
    "cnPii" | "redactUnreadAction" | "ocrEngine" | "ocrMirrorUrl"
  >;
};
export type EffectiveProviderExecutionPolicy = {
  context: Required<ContextPolicy>;
  privacy: Omit<
    Required<PrivacyPolicy>,
    "cnPii" | "redactUnreadAction" | "ocrEngine" | "ocrMirrorUrl"
  > &
    Pick<PrivacyPolicy, "cnPii" | "redactUnreadAction" | "ocrEngine" | "ocrMirrorUrl">;
};

/** 全局默认策略；模型容量、输出预算和账号状态继续由原 owner 提供。 */
export function resolveProviderExecutionPolicy(
  raw?: ProviderExecutionPolicy | null,
): EffectiveProviderExecutionPolicy {
  const policy = providerExecutionPolicySchema.parse(raw ?? {});
  const mergedPrivacy: EffectiveProviderExecutionPolicy["privacy"] = {
    ...DEFAULT_PROVIDER_EXECUTION_POLICY.privacy,
    ...policy.privacy,
  };
  // 仅在显式配置时保留可选 OCR / CN PII 字段，确保默认策略作用域哈希与既有加密会话完全兼容。
  if (!mergedPrivacy.cnPii) delete mergedPrivacy.cnPii;
  if (mergedPrivacy.redactUnreadAction === undefined) delete mergedPrivacy.redactUnreadAction;
  if (mergedPrivacy.ocrEngine === undefined) delete mergedPrivacy.ocrEngine;
  if (!mergedPrivacy.ocrMirrorUrl) delete mergedPrivacy.ocrMirrorUrl;
  return {
    context: { ...DEFAULT_PROVIDER_EXECUTION_POLICY.context, ...policy.context },
    privacy: mergedPrivacy,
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
    redactedImages: z.number().int().nonnegative().optional(),
    unreadImages: z.number().int().nonnegative().optional(),
    ocrEngine: z.string().max(64).optional(),
    /** 按脱敏类别汇总的命中位置计数（仅类别码与正整数，绝不记录原文或片段）。 */
    kindCounts: z
      .record(z.string().regex(/^[A-Z]{2,16}$/u), z.number().int().positive())
      .refine((value) => Object.keys(value).length <= 20)
      .optional(),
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
