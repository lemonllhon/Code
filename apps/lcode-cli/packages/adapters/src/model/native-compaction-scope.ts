import { createHash } from "node:crypto";
import type { RegistryProviderConfig } from "@lcode/provider";
import type { NativeCompactionCapability } from "@lcode/contracts";

export function nativeScopeHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function resolveNativeCompactionCapability(input: {
  providerId: string;
  modelId: string;
  providerConfig: RegistryProviderConfig;
  providerSaveGeneration?: string;
  dynamicAuth?: boolean;
}): NativeCompactionCapability {
  const { providerConfig: config, modelId } = input;
  if (config.api.type === "openai-chat-completions")
    return { status: "unsupported", reason: "protocol_has_no_native_compaction" };
  if (input.dynamicAuth || config.access.type !== "api-key")
    return { status: "unknown", reason: "unverified_auth_scope" };
  const configuredKeys = config.access.apiKeys;
  const keys = configuredKeys?.filter((key) => key.enabled !== false && key.apiKey.trim());
  const apiKey = configuredKeys?.length
    ? keys?.length === 1
      ? keys[0]!.apiKey
      : undefined
    : config.access.apiKey;
  if (!apiKey) return { status: "unknown", reason: "unverified_or_multiple_credentials" };
  const protocol = config.api.type;
  const endpoint = config.api.baseUrl?.replace(/\/+$/u, "");
  const official =
    protocol === "openai-responses" ? "https://api.openai.com/v1" : "https://api.anthropic.com/v1";
  if (endpoint !== official) return { status: "unknown", reason: "unverified_endpoint" };
  const supported =
    protocol === "openai-responses"
      ? // 不能仅凭 gpt-* 名称推断原生接口；未确认的变体继续走通用压缩。
        modelId === "gpt-6-astra"
      : /^(?:claude-(?:opus-4-[67]|sonnet-4-6|opus-5-5|sonnet-5-5|haiku-5-5|fable-5-1))(?:-\d{8})?$/u.test(
          modelId,
        );
  if (!supported) return { status: "unknown", reason: "unverified_model" };
  return {
    status: "supported",
    modelId,
    protocol,
    reason: "documented_official_static_scope",
    scopeKey: nativeScopeHash([
      input.providerId,
      modelId,
      endpoint,
      input.providerSaveGeneration,
      apiKey,
      config.api.headers,
      1,
    ]),
  };
}
