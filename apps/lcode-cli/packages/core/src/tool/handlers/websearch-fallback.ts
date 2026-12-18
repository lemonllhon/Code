import {
  CoreErrorType,
  createCoreError,
  type WebSearchInput,
  type WebSearchOutput,
  type WebSearchResultItem,
  type WebSearchSource,
} from "@lcode/contracts";
import {
  normalizeWebSearchFallbackEndpoint,
  type WebSearchFallbackConfig,
  type WebSearchFallbackProvider,
} from "@lcode/shared";

const DEFAULT_FALLBACK_TIMEOUT_MS = 30_000;
const MAX_SUMMARY_CHARS = 6_000;
const MAX_SNIPPET_CHARS = 900;

export interface WebSearchFallbackExecutionOptions {
  abortSignal: AbortSignal;
  startedAt: number;
  toolCallId: string;
}

interface RawFallbackSearchPayload {
  answer?: string;
  items: Array<{
    url: string;
    title?: string;
    snippet?: string;
    pageAge?: string;
  }>;
}

type ActiveFallbackProvider = Exclude<WebSearchFallbackProvider, "none">;

function normalizeDomainRule(domain: string): string {
  return domain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//u, "")
    .replace(/\/.*$/u, "")
    .replace(/^\*\./u, "")
    .replace(/^\./u, "");
}

function hostMatchesRule(hostname: string, rule: string): boolean {
  const normalizedHost = hostname.toLowerCase();
  const normalizedRule = normalizeDomainRule(rule);
  if (!normalizedRule) return false;
  return normalizedHost === normalizedRule || normalizedHost.endsWith(`.${normalizedRule}`);
}

function filterAndNormalizeUrl(
  rawUrl: string,
  allowedDomains?: readonly string[],
  blockedDomains?: readonly string[],
): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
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
  const host = parsed.hostname;
  if (allowedDomains && allowedDomains.length > 0) {
    if (!allowedDomains.some((rule) => hostMatchesRule(host, rule))) return null;
  }
  if (blockedDomains && blockedDomains.length > 0) {
    if (blockedDomains.some((rule) => hostMatchesRule(host, rule))) return null;
  }
  return parsed.href;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function buildBackendRequest(
  provider: ActiveFallbackProvider,
  endpoint: string,
  input: WebSearchInput,
  config: WebSearchFallbackConfig,
): { url: string; init: RequestInit } {
  const maxResults = Math.min(20, Math.max(1, config.maxResults ?? 8));
  const crawlResults = Math.min(5, Math.max(0, config.crawlResults ?? 0));
  const apiKey = config.apiKey?.trim() ?? "";

  if (provider === "search1api") {
    return {
      url: `${endpoint}/search`,
      init: {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          query: input.query,
          search_service: "google",
          max_results: maxResults,
          crawl_results: crawlResults,
          ...(input.allowed_domains?.length ? { include_sites: input.allowed_domains } : {}),
          ...(input.blocked_domains?.length ? { exclude_sites: input.blocked_domains } : {}),
        }),
      },
    };
  }

  if (provider === "tavily") {
    return {
      url: `${endpoint}/search`,
      init: {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          api_key: apiKey,
          query: input.query,
          max_results: maxResults,
          include_answer: true,
          include_raw_content: crawlResults > 0,
          ...(input.allowed_domains?.length ? { include_domains: input.allowed_domains } : {}),
          ...(input.blocked_domains?.length ? { exclude_domains: input.blocked_domains } : {}),
        }),
      },
    };
  }

  if (provider === "exa") {
    return {
      url: `${endpoint}/search`,
      init: {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "x-api-key": apiKey,
        },
        body: JSON.stringify({
          query: input.query,
          numResults: maxResults,
          contents:
            crawlResults > 0
              ? { text: { maxCharacters: MAX_SNIPPET_CHARS } }
              : { highlights: { numSentences: 3 } },
          ...(input.allowed_domains?.length ? { includeDomains: input.allowed_domains } : {}),
          ...(input.blocked_domains?.length ? { excludeDomains: input.blocked_domains } : {}),
        }),
      },
    };
  }

  // Self-hosted SearXNG JSON endpoint
  const searchUrl = new URL(`${endpoint}/search`);
  searchUrl.searchParams.set("format", "json");
  searchUrl.searchParams.set("q", input.query);
  return {
    url: searchUrl.href,
    init: {
      method: "GET",
      headers: {
        Accept: "application/json",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
    },
  };
}

function parseBackendPayload(
  provider: ActiveFallbackProvider,
  raw: unknown,
): RawFallbackSearchPayload {
  const root = asRecord(raw);
  if (!root) return { items: [] };
  const rows = Array.isArray(root.results) ? root.results : [];
  const answer = asString(root.answer);

  const items: RawFallbackSearchPayload["items"] = [];
  for (const row of rows) {
    const rec = asRecord(row);
    if (!rec) continue;
    const url = asString(rec.url) ?? asString(rec.link);
    if (!url) continue;
    const title = asString(rec.title);
    const pageAge = asString(rec.publishedDate) ?? asString(rec.published_date);
    let snippet: string | undefined;
    if (provider === "search1api") {
      snippet = asString(rec.content) ?? asString(rec.snippet);
    } else if (provider === "tavily") {
      snippet = asString(rec.raw_content) ?? asString(rec.content);
    } else if (provider === "exa") {
      const highlights = Array.isArray(rec.highlights)
        ? rec.highlights.filter((h): h is string => typeof h === "string").join(" ")
        : undefined;
      snippet = asString(rec.text) ?? asString(highlights);
    } else {
      snippet = asString(rec.content) ?? asString(rec.snippet);
    }
    items.push({ url, title, snippet, pageAge });
  }
  return { answer, items };
}

function buildSummary(
  payload: RawFallbackSearchPayload,
  filteredItems: Array<{ url: string; title?: string; snippet?: string }>,
  crawlResults: number,
): string | undefined {
  const sections: string[] = [];
  if (payload.answer) {
    sections.push(payload.answer);
  }
  const snippetLimit = crawlResults > 0 ? Math.max(crawlResults, 3) : 3;
  for (const item of filteredItems.slice(0, snippetLimit)) {
    if (!item.snippet) continue;
    const clipped = item.snippet.replace(/\s+/gu, " ").trim().slice(0, MAX_SNIPPET_CHARS);
    sections.push(`- ${item.title ?? item.url}: ${clipped}`);
  }
  const combined = sections.join("\n").trim();
  if (!combined) return undefined;
  return combined.length > MAX_SUMMARY_CHARS
    ? `${combined.slice(0, MAX_SUMMARY_CHARS - 1)}…`
    : combined;
}

/**
 * 外置 WebSearch 兜底执行器（仅在模型无原生联网搜索能力时调用）。
 * 强制 redirect:"error" 防凭据跟随跳转；非 2xx 立即取消响应体防密钥回显；
 * 402 返回不可重试错误阻断 Agent 死循环重试。
 */
export async function executeWebSearchFallback(
  input: WebSearchInput,
  config: WebSearchFallbackConfig & { provider: ActiveFallbackProvider },
  options: WebSearchFallbackExecutionOptions,
): Promise<WebSearchOutput> {
  const endpoint = normalizeWebSearchFallbackEndpoint(config.provider, config.endpoint);
  if (!endpoint) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      `Invalid WebSearch fallback endpoint for provider "${config.provider}".`,
      {
        context: { toolCallId: options.toolCallId, provider: config.provider },
        recoverable: false,
      },
    );
  }

  options.abortSignal.throwIfAborted();
  const { url, init } = buildBackendRequest(config.provider, endpoint, input, config);
  const timeoutMs = config.timeoutMs ?? DEFAULT_FALLBACK_TIMEOUT_MS;

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.any([options.abortSignal, AbortSignal.timeout(timeoutMs)]),
    });
  } catch (error) {
    if (options.abortSignal.aborted) {
      throw error;
    }
    throw createCoreError(
      CoreErrorType.ToolExecutionFailed,
      `WebSearch fallback (${config.provider}) request failed or was redirected.`,
      {
        context: { toolCallId: options.toolCallId, provider: config.provider },
        recoverable: true,
      },
    );
  }

  if (!response.ok) {
    // 非 2xx 响应体可能回显客户端发送的凭据，必须立即取消流而非读取正文。
    await response.body?.cancel();
    if (response.status === 402) {
      throw createCoreError(
        CoreErrorType.ConfigurationError,
        `WebSearch fallback (${config.provider}) failed with HTTP 402: account credits are exhausted. Tell the user to top up or switch search fallback providers; retrying will not help.`,
        {
          context: {
            toolCallId: options.toolCallId,
            provider: config.provider,
            status: 402,
            nonRetryable: true,
          },
          recoverable: false,
        },
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw createCoreError(
        CoreErrorType.ConfigurationError,
        `WebSearch fallback (${config.provider}) authentication failed (HTTP ${response.status}). Check your configured API key.`,
        {
          context: {
            toolCallId: options.toolCallId,
            provider: config.provider,
            status: response.status,
            nonRetryable: true,
          },
          recoverable: false,
        },
      );
    }
    throw createCoreError(
      CoreErrorType.ToolExecutionFailed,
      `WebSearch fallback (${config.provider}) returned HTTP ${response.status}.`,
      {
        context: {
          toolCallId: options.toolCallId,
          provider: config.provider,
          status: response.status,
        },
        recoverable: true,
      },
    );
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw createCoreError(
      CoreErrorType.ToolExecutionFailed,
      `WebSearch fallback (${config.provider}) returned invalid JSON.`,
      {
        context: { toolCallId: options.toolCallId, provider: config.provider },
        recoverable: true,
      },
    );
  }

  const parsed = parseBackendPayload(config.provider, json);
  const maxResults = Math.min(20, Math.max(1, config.maxResults ?? 8));
  const seen = new Set<string>();
  const filtered: Array<{ url: string; title?: string; snippet?: string; pageAge?: string }> = [];

  for (const item of parsed.items) {
    const cleanUrl = filterAndNormalizeUrl(item.url, input.allowed_domains, input.blocked_domains);
    if (!cleanUrl || seen.has(cleanUrl)) continue;
    seen.add(cleanUrl);
    filtered.push({ ...item, url: cleanUrl });
    if (filtered.length >= maxResults) break;
  }

  const results: WebSearchResultItem[] = filtered.map((item) => ({
    url: item.url,
    ...(item.title ? { title: item.title } : {}),
    ...(item.pageAge ? { pageAge: item.pageAge } : {}),
  }));
  const sources: WebSearchSource[] = filtered.map((item) => ({
    url: item.url,
    ...(item.title ? { title: item.title } : {}),
  }));

  return {
    query: input.query,
    results,
    sources,
    summary: buildSummary(parsed, filtered, config.crawlResults ?? 0),
    durationMs: Date.now() - options.startedAt,
    webSearchRequests: 1,
  };
}
