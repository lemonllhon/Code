import assert from "node:assert/strict";
import test from "node:test";
import {
  isWebSearchFallbackUsable,
  normalizeWebSearchFallbackEndpoint,
  resolveEffectiveWebSearchFallback,
  sanitizeWebSearchFallbackForLog,
} from "./websearch-fallback.js";

test("U08 websearch-fallback validates endpoints, credentials, env fallback, and log sanitization", () => {
  assert.equal(normalizeWebSearchFallbackEndpoint("search1api"), "https://api.search1api.com");
  assert.equal(normalizeWebSearchFallbackEndpoint("tavily"), "https://api.tavily.com");
  assert.equal(normalizeWebSearchFallbackEndpoint("exa"), "https://api.exa.ai");
  assert.equal(normalizeWebSearchFallbackEndpoint("searxng"), null);
  assert.equal(
    normalizeWebSearchFallbackEndpoint("searxng", "http://127.0.0.1:8080/"),
    "http://127.0.0.1:8080",
  );
  // 拒绝带内嵌账号密码或非 http(s) 协议的端点
  assert.equal(
    normalizeWebSearchFallbackEndpoint("searxng", "https://user:pass@searx.example.com"),
    null,
  );
  assert.equal(normalizeWebSearchFallbackEndpoint("searxng", "file:///etc/passwd"), null);

  assert.equal(
    isWebSearchFallbackUsable({ enabled: true, provider: "search1api", apiKey: "" }),
    false,
  );
  assert.equal(
    isWebSearchFallbackUsable({ enabled: true, provider: "search1api", apiKey: "s1-key" }),
    true,
  );
  assert.equal(
    isWebSearchFallbackUsable({
      enabled: true,
      provider: "searxng",
      endpoint: "http://127.0.0.1:8888",
    }),
    true,
  );

  const fromEnv = resolveEffectiveWebSearchFallback(undefined, {
    LCODE_WEBSEARCH_FALLBACK_PROVIDER: "tavily",
    LCODE_WEBSEARCH_FALLBACK_API_KEY: "tvly-secret",
    LCODE_WEBSEARCH_FALLBACK_CRAWL_RESULTS: "2",
    LCODE_WEBSEARCH_FALLBACK_MAX_RESULTS: "6",
  });
  assert.deepEqual(fromEnv, {
    enabled: true,
    provider: "tavily",
    endpoint: undefined,
    apiKey: "tvly-secret",
    crawlResults: 2,
    maxResults: 6,
  });

  const safeLog = sanitizeWebSearchFallbackForLog(fromEnv);
  assert.equal(safeLog.hasApiKey, true);
  assert.equal(JSON.stringify(safeLog).includes("tvly-secret"), false);
});
