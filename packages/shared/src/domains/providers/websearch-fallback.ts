import { z } from "zod";

export const WEBSEARCH_FALLBACK_PROVIDERS = [
  "none",
  "search1api",
  "tavily",
  "exa",
  "searxng",
] as const;

export type WebSearchFallbackProvider = (typeof WEBSEARCH_FALLBACK_PROVIDERS)[number];

export const WEBSEARCH_FALLBACK_DEFAULT_ENDPOINTS: Readonly<
  Record<Exclude<WebSearchFallbackProvider, "none" | "searxng">, string>
> = {
  search1api: "https://api.search1api.com",
  tavily: "https://api.tavily.com",
  exa: "https://api.exa.ai",
};

export const webSearchFallbackProviderSchema = z.enum(WEBSEARCH_FALLBACK_PROVIDERS);

export const webSearchFallbackConfigSchema = z.object({
  enabled: z.boolean().default(false),
  provider: webSearchFallbackProviderSchema.default("none"),
  endpoint: z.string().trim().max(512).optional(),
  apiKey: z.string().trim().max(512).optional(),
  crawlResults: z.number().int().min(0).max(5).default(0),
  maxResults: z.number().int().min(1).max(20).default(8),
  timeoutMs: z.number().int().min(3_000).max(60_000).optional(),
});

export type WebSearchFallbackConfig = z.infer<typeof webSearchFallbackConfigSchema>;

export const DEFAULT_WEBSEARCH_FALLBACK_CONFIG: WebSearchFallbackConfig = {
  enabled: false,
  provider: "none",
  crawlResults: 0,
  maxResults: 8,
};

export function normalizeWebSearchFallbackEndpoint(
  provider: WebSearchFallbackProvider,
  endpoint?: string,
): string | null {
  const raw =
    endpoint?.trim() ||
    (provider !== "none" && provider !== "searxng"
      ? WEBSEARCH_FALLBACK_DEFAULT_ENDPOINTS[provider]
      : "");
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password
  ) {
    return null;
  }
  return parsed.href.replace(/\/+$/u, "");
}

export function isWebSearchFallbackUsable(
  config?: Partial<WebSearchFallbackConfig> | null,
): config is WebSearchFallbackConfig & { provider: Exclude<WebSearchFallbackProvider, "none"> } {
  if (!config || config.enabled !== true) return false;
  const provider = config.provider;
  if (!provider || provider === "none") return false;
  const endpoint = normalizeWebSearchFallbackEndpoint(provider, config.endpoint);
  if (!endpoint) return false;
  if (provider === "searxng") {
    return true;
  }
  return typeof config.apiKey === "string" && config.apiKey.trim().length > 0;
}

export function resolveEffectiveWebSearchFallback(
  config?: Partial<WebSearchFallbackConfig> | null,
  env: Readonly<Record<string, string | undefined>> = typeof process !== "undefined"
    ? process.env
    : {},
): WebSearchFallbackConfig | undefined {
  if (config) {
    const parsed = webSearchFallbackConfigSchema.safeParse(config);
    if (parsed.success) {
      return parsed.data;
    }
  }
  const envProvider = env.LCODE_WEBSEARCH_FALLBACK_PROVIDER?.trim().toLowerCase();
  const providerParsed = webSearchFallbackProviderSchema.safeParse(envProvider);
  if (!providerParsed.success || providerParsed.data === "none") {
    return undefined;
  }
  const crawlNum = Number.parseInt(env.LCODE_WEBSEARCH_FALLBACK_CRAWL_RESULTS ?? "0", 10);
  const maxNum = Number.parseInt(env.LCODE_WEBSEARCH_FALLBACK_MAX_RESULTS ?? "8", 10);
  const parsed = webSearchFallbackConfigSchema.safeParse({
    enabled: true,
    provider: providerParsed.data,
    endpoint: env.LCODE_WEBSEARCH_FALLBACK_ENDPOINT?.trim() || undefined,
    apiKey: env.LCODE_WEBSEARCH_FALLBACK_API_KEY?.trim() || undefined,
    crawlResults: Number.isFinite(crawlNum) ? Math.min(5, Math.max(0, crawlNum)) : 0,
    maxResults: Number.isFinite(maxNum) ? Math.min(20, Math.max(1, maxNum)) : 8,
  });
  return parsed.success ? parsed.data : undefined;
}

/**
 * 脱敏后的诊断摘要：绝不包含 apiKey 原文。
 */
export function sanitizeWebSearchFallbackForLog(config?: Partial<WebSearchFallbackConfig> | null): {
  enabled: boolean;
  provider: WebSearchFallbackProvider;
  hasEndpoint: boolean;
  hasApiKey: boolean;
  crawlResults: number;
  maxResults: number;
} {
  return {
    enabled: config?.enabled === true,
    provider: config?.provider ?? "none",
    hasEndpoint: Boolean(config?.endpoint?.trim()),
    hasApiKey: Boolean(config?.apiKey?.trim()),
    crawlResults: typeof config?.crawlResults === "number" ? config.crawlResults : 0,
    maxResults: typeof config?.maxResults === "number" ? config.maxResults : 8,
  };
}
