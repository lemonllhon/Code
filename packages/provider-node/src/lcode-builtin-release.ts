import { z } from "zod";
import type { ProviderBuiltinReleaseSchemaSection } from "@lcode/shared";
import {
  parseLCodeBuiltinModelConfigRules,
  parseLCodeBuiltinProviderConfigRules,
  type ModelConfigRules,
  type ProviderConfigMap,
  type ProviderTemplateMap,
} from "@lcode/provider";

export const LCODE_BUILTIN_RELEASE_SCHEMA_VERSION = 1 as const;
const RETIRED_ZAPI_PROVIDER_ID = "builtin:zapi";

export interface LCodeBuiltinConfigContent {
  readonly providers: ProviderConfigMap;
  readonly providerTemplates: ProviderTemplateMap;
  readonly modelConfigRules: ModelConfigRules;
}

export interface LCodeBuiltinRelease {
  readonly schemaVersion: typeof LCODE_BUILTIN_RELEASE_SCHEMA_VERSION;
  readonly revision: number;
  readonly config: LCodeBuiltinConfigContent;
}

const releaseSchema = z
  .object({
    schemaVersion: z.literal(LCODE_BUILTIN_RELEASE_SCHEMA_VERSION),
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    config: z
      .object({
        providerConfigRules: z.unknown(),
        modelConfigRules: z.unknown(),
      })
      .strict(),
  })
  .strict();

const retiredAccountRuleSchema = z.object({
  providerId: z.string(),
  config: z.object({
    access: z.object({
      type: z.literal("zhipu-account"),
      accountType: z.enum(["zai", "bigmodel"]),
      mode: z.enum(["off-peak", "highspeed"]),
    }),
  }),
});
const providerRulesEnvelope = z.looseObject({ providerRules: z.array(z.unknown()) });
const modelRulesEnvelope = z.looseObject({ builtinProviderModelRules: z.array(z.unknown()) });
const modelRuleProvider = z.object({ providerId: z.string() });

function retiredAccountId(input: unknown): string | undefined {
  const parsed = retiredAccountRuleSchema.safeParse(input);
  if (!parsed.success) return undefined;
  const { providerId, config } = parsed.data;
  const { accountType, mode } = config.access;
  const slot = mode === "off-peak" ? "offpeak-idle-plan" : "highspeed-card";
  return providerId === `account:${accountType}-${slot}` ? providerId : undefined;
}

export class LCodeBuiltinReleaseValidationError extends Error {
  constructor(readonly section: ProviderBuiltinReleaseSchemaSection) {
    super(`LCode Built-in release validation failed (${section})`);
  }
}

function validateSection<T>(section: ProviderBuiltinReleaseSchemaSection, parse: () => T): T {
  try {
    return parse();
  } catch {
    // Zod 和规则解析异常可能带发布正文。跨下载边界仅保留固定阶段。
    throw new LCodeBuiltinReleaseValidationError(section);
  }
}

export function decodeLCodeBuiltinRelease(input: unknown): LCodeBuiltinRelease {
  const parsed = validateSection("release-envelope", () => releaseSchema.parse(input));
  const retiredIds = new Set<string>();
  const { providers, providerTemplates } = validateSection("provider-rules", () => {
    const envelope = providerRulesEnvelope.parse(parsed.config.providerConfigRules);
    // CDN 仍会发布已下线的四个账号条目。精确过滤身份与模式，保留活跃规则的严格校验。
    const providerRules = envelope.providerRules.filter((rule) => {
      const retired = retiredAccountId(rule);
      if (!retired) return true;
      retiredIds.add(retired);
      return false;
    });
    return parseLCodeBuiltinProviderConfigRules({ ...envelope, providerRules });
  });
  // ZAPI 已退出产品，旧 Remote Release 或 LKG 不能在 Renderer 静态入口删除后
  // 又通过目标 Host Registry 将它重新发布。拒绝整份不兼容 Release，让 Source 回落到兼容候选。
  if (providers.has(RETIRED_ZAPI_PROVIDER_ID)) {
    throw new LCodeBuiltinReleaseValidationError("provider-rules");
  }
  return Object.freeze({
    schemaVersion: LCODE_BUILTIN_RELEASE_SCHEMA_VERSION,
    revision: parsed.revision,
    config: Object.freeze({
      providers,
      providerTemplates,
      modelConfigRules: validateSection("model-rules", () => {
        const input = parsed.config.modelConfigRules;
        if (!retiredIds.size) return parseLCodeBuiltinModelConfigRules(input);
        const envelope = modelRulesEnvelope.parse(input);
        const builtinProviderModelRules = envelope.builtinProviderModelRules.filter((rule) => {
          const parsed = modelRuleProvider.safeParse(rule);
          return !parsed.success || !retiredIds.has(parsed.data.providerId);
        });
        return parseLCodeBuiltinModelConfigRules({ ...envelope, builtinProviderModelRules });
      }),
    }),
  });
}

export function encodeLCodeBuiltinRelease(release: LCodeBuiltinRelease): object {
  return {
    schemaVersion: LCODE_BUILTIN_RELEASE_SCHEMA_VERSION,
    revision: release.revision,
    config: {
      providerConfigRules: {
        templateRules: release.config.providerTemplates.toJSON(),
        providerRules: release.config.providers.toJSON(),
      },
      modelConfigRules: release.config.modelConfigRules.toLCodeBuiltinJSON(),
    },
  };
}

export function serializeLCodeBuiltinRelease(release: LCodeBuiltinRelease): string {
  return JSON.stringify(encodeLCodeBuiltinRelease(release));
}
