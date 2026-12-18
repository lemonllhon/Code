import type { JsonObject, JsonValue } from "@lcode/model-option-map";

const OPENAI_REASONING_SAMPLING_RE = /^(?:o[134](?:$|-)|gpt-[56](?:$|[.-]))/iu;
const GEMINI_4_PLUS_RE = /^gemini-(\d+)/iu;

const MISTRAL_CHAT_FORBIDDEN_FIELDS = [
  "store",
  "user",
  "safety_identifier",
  "prompt_cache_retention",
  "prompt_cache_options",
  "verbosity",
  "logit_bias",
  "modalities",
  "audio",
  "web_search_options",
  "functions",
  "function_call",
  "thinking",
  "enable_thinking",
  "reasoning",
] as const;

export interface ProviderRequestCompatContext {
  readonly providerId?: string;
  readonly providerKind?: string;
  readonly url?: string;
}

function parseUrlSafe(raw?: string): URL | undefined {
  if (!raw) return undefined;
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
}

function isOfficialOpenAiOrAzureOrCopilotHost(context: ProviderRequestCompatContext): boolean {
  const host = parseUrlSafe(context.url)?.hostname.toLowerCase() ?? "";
  if (
    host === "api.openai.com" ||
    host === "chatgpt.com" ||
    host.endsWith(".openai.azure.com") ||
    host.endsWith(".cognitiveservices.azure.com") ||
    host === "api.githubcopilot.com" ||
    host.endsWith(".githubcopilot.com")
  ) {
    return true;
  }
  const pid = context.providerId?.toLowerCase() ?? "";
  return pid === "oauth:copilot" || pid === "oauth:codex" || pid === "oauth:chatgpt-api";
}

function isMistralChatEndpoint(context: ProviderRequestCompatContext): boolean {
  const parsed = parseUrlSafe(context.url);
  if (!parsed || !parsed.pathname.endsWith("/chat/completions")) return false;
  const host = parsed.hostname.toLowerCase();
  if (host === "api.mistral.ai" || host.endsWith(".mistral.ai")) return true;
  const pid = context.providerId?.toLowerCase() ?? "";
  return pid === "mistral" || pid.startsWith("mistral:") || pid.startsWith("builtin:mistral");
}

function isRecord(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function reasoningEffortOf(body: JsonObject): string {
  if (typeof body.reasoning_effort === "string") return body.reasoning_effort.trim().toLowerCase();
  if (isRecord(body.reasoning) && typeof body.reasoning.effort === "string") {
    return body.reasoning.effort.trim().toLowerCase();
  }
  return "";
}

/**
 * R06-1: 严格限定 OpenAI/Azure/Copilot 的 o1/o3/o4/gpt-5/gpt-6 推理模型在非 none 档位剥离 temperature/top_p，
 * 避免上游 400 "Unsupported parameter / Only the default value is supported"；中继/OpenRouter/其他模型不变。
 */
export function stripOpenAiReasoningSampling(
  body: JsonObject,
  context: ProviderRequestCompatContext,
): JsonObject {
  if (!isOfficialOpenAiOrAzureOrCopilotHost(context)) return body;
  const model = typeof body.model === "string" ? body.model.split("/").pop() ?? body.model : "";
  if (!OPENAI_REASONING_SAMPLING_RE.test(model)) return body;
  if (reasoningEffortOf(body) === "none") return body;
  if (body.temperature === undefined && body.top_p === undefined && body.top_k === undefined) {
    return body;
  }
  const next: Record<string, JsonValue> = { ...body };
  delete next.temperature;
  delete next.top_p;
  delete next.top_k;
  return next;
}

/**
 * R06-2: 严格限定 Mistral `/chat/completions`（其 OpenAPI 定义 additionalProperties=false）：
 * 剥离 OpenAI 专有扩展字段并将 max_completion_tokens→max_tokens、seed→random_seed；不影响其他厂商或 /responses。
 */
export function fitMistralChatRequest(
  body: JsonObject,
  context: ProviderRequestCompatContext,
): JsonObject {
  if (!isMistralChatEndpoint(context)) return body;
  const next: Record<string, JsonValue> = { ...body };
  let changed = false;
  for (const field of MISTRAL_CHAT_FORBIDDEN_FIELDS) {
    if (Object.hasOwn(next, field)) {
      delete next[field];
      changed = true;
    }
  }
  if (Object.hasOwn(next, "max_completion_tokens")) {
    if (!Object.hasOwn(next, "max_tokens") && next.max_completion_tokens !== undefined) {
      next.max_tokens = next.max_completion_tokens;
    }
    delete next.max_completion_tokens;
    changed = true;
  }
  if (Object.hasOwn(next, "seed")) {
    if (!Object.hasOwn(next, "random_seed") && next.seed !== undefined) {
      next.random_seed = next.seed;
    }
    delete next.seed;
    changed = true;
  }
  return changed ? next : body;
}

function gemini4LevelForBudget(budget: number): "low" | "medium" | "high" | undefined {
  if (budget < 0) return undefined;
  if (budget === 0 || budget <= 4096) return "low";
  if (budget <= 16_384) return "medium";
  return "high";
}

function rewriteThinkingConfigBudget(cfg: JsonObject): JsonObject | undefined {
  const key = Object.hasOwn(cfg, "thinkingBudget")
    ? "thinkingBudget"
    : Object.hasOwn(cfg, "thinking_budget")
      ? "thinking_budget"
      : undefined;
  if (!key) return undefined;
  const raw = cfg[key];
  const next: Record<string, JsonValue> = { ...cfg };
  delete next[key];
  const levelKey = key === "thinkingBudget" ? "thinkingLevel" : "thinking_level";
  if (typeof raw === "number" && Number.isFinite(raw) && !Object.hasOwn(next, levelKey)) {
    const mapped = gemini4LevelForBudget(raw);
    if (mapped) next[levelKey] = mapped;
  }
  return next;
}

/**
 * R06-3: 将 Gemini 4+ 原生/OpenAI-compatible 请求中的 thinkingBudget 转为 thinkingLevel，
 * 避免 Vertex AI / AI Studio 返回 400 "Thinking budget is not supported for this model"。
 */
export function normalizeGemini4ThinkingBudget(body: JsonObject): JsonObject {
  const model = typeof body.model === "string" ? body.model.split("/").pop() ?? body.model : "";
  const major = Number(GEMINI_4_PLUS_RE.exec(model)?.[1] ?? "0");
  if (!Number.isFinite(major) || major < 4) return body;

  let next = body;
  if (isRecord(body.generationConfig) && isRecord(body.generationConfig.thinkingConfig)) {
    const rewritten = rewriteThinkingConfigBudget(body.generationConfig.thinkingConfig);
    if (rewritten) {
      next = {
        ...next,
        generationConfig: { ...body.generationConfig, thinkingConfig: rewritten },
      };
    }
  }
  if (
    isRecord(next.extra_body) &&
    isRecord(next.extra_body.google) &&
    isRecord(next.extra_body.google.thinking_config)
  ) {
    const rewritten = rewriteThinkingConfigBudget(next.extra_body.google.thinking_config);
    if (rewritten) {
      next = {
        ...next,
        extra_body: {
          ...next.extra_body,
          google: { ...next.extra_body.google, thinking_config: rewritten },
        },
      };
    }
  }
  return next;
}

export function applyProviderRequestCompat(
  body: JsonObject,
  context: ProviderRequestCompatContext,
): JsonObject {
  let out = stripOpenAiReasoningSampling(body, context);
  out = fitMistralChatRequest(out, context);
  out = normalizeGemini4ThinkingBudget(out);
  return out;
}
