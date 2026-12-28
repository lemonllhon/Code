import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DialogHeader } from "@/components/ui/dialog.js";
import type { IntlInstance } from "@/shared/i18n/IntlProvider.js";
import enUS from "@/shared/i18n/locales/en-US.js";
import zhCN from "@/shared/i18n/locales/zh-CN.js";
import {
  isCompactRapidRefillBreakerError,
  resolveChatErrorBannerDisplayMessage,
} from "./chatErrorBannerMessage.js";

function makeIntl(locale: "zh-CN" | "en-US"): IntlInstance {
  const messages: Record<string, string> = locale === "zh-CN" ? zhCN : enUS;
  return {
    formatMessage({ id }, values) {
      let text = messages[id] ?? id;
      if (values) {
        for (const [key, value] of Object.entries(values)) {
          text = text.replaceAll(`{${key}}`, String(value));
        }
      }
      return text;
    },
  };
}

test("U02: resolveChatErrorBannerDisplayMessage localizes compact_rapid_refill_breaker in zh-CN and en-US", () => {
  const attributedError = {
    code: "ModelContextExceeded",
    message:
      "Autocompact stopped because the context refilled within fewer than 3 tool turns after compaction 3 times in a row. A file or tool output may be too large. Read it in smaller chunks, or start a new session.",
    attribution: {
      source: "runtime" as const,
      reason: "compact_rapid_refill_breaker",
    },
  };
  const legacyUnattributedError = {
    code: "ModelContextExceeded",
    message:
      "Autocompact stopped because the context refilled within fewer than 3 tool turns after compaction 3 times in a row.",
  };

  assert.equal(isCompactRapidRefillBreakerError(attributedError), true);
  assert.equal(isCompactRapidRefillBreakerError(legacyUnattributedError), true);

  assert.match(
    resolveChatErrorBannerDisplayMessage(attributedError, makeIntl("zh-CN")),
    /自动压缩已停止.*连续 3 次.*图片或工具输出/u,
  );
  assert.match(
    resolveChatErrorBannerDisplayMessage(legacyUnattributedError, makeIntl("zh-CN")),
    /自动压缩已停止/u,
  );
  assert.match(
    resolveChatErrorBannerDisplayMessage(attributedError, makeIntl("en-US")),
    /Autocompact stopped because the context refilled.*file, image, or tool output/u,
  );
});

test("Antigravity empty response uses its own localized recovery guidance", () => {
  const error = {
    code: "InvalidModelResponse",
    message: "Turn execution failed",
    attribution: { providerErrorCode: "OAUTH_AGY_EMPTY_RESPONSE", reason: "server_error" },
  };
  const zh = resolveChatErrorBannerDisplayMessage(error, makeIntl("zh-CN"));
  const en = resolveChatErrorBannerDisplayMessage(error, makeIntl("en-US"));
  assert.match(zh, /Antigravity.*正文.*工具.*继续/u);
  assert.match(en, /Antigravity.*text.*tool.*continu/iu);
  assert.doesNotMatch(zh + en, /额度|授权|token|plan issues/iu);
  assert.equal(
    resolveChatErrorBannerDisplayMessage(
      { message: "ordinary failure", code: "api_error" },
      makeIntl("zh-CN"),
    ),
    "ordinary failure",
  );
});

test("U02: DialogHeader reserves pr-8 right clearance for DialogContent close button", () => {
  const html = renderToStaticMarkup(<DialogHeader>Error title</DialogHeader>);
  assert.match(html, /class="[^"]*\bpr-8\b[^"]*"/u);
});
