import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { WebSearchFallbackCardView } from "./WebSearchFallbackCard.js";

test("U08 WebSearchFallbackCardView renders backend options, masked key field, and non-dual-dispatch notice", () => {
  const html = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <WebSearchFallbackCardView
        config={{
          enabled: true,
          provider: "search1api",
          apiKey: "s1-secret",
          crawlResults: 2,
          maxResults: 8,
        }}
        onSave={async () => {}}
      />
    </LCodeIntlProvider>,
  );

  assert.ok(html.includes('data-testid="websearch-fallback-card"'));
  assert.ok(html.includes("外置联网搜索兜底"));
  assert.ok(html.includes("兜底已启用"));
  assert.ok(html.includes("绝不重复发请求"));
  assert.ok(html.includes("Search1API"));
  assert.ok(html.includes("Tavily Search"));
  assert.ok(html.includes("Exa Search"));
  assert.ok(html.includes("SearXNG"));
  assert.ok(html.includes('type="password"'));
});
