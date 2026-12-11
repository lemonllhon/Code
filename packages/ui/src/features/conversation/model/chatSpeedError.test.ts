import assert from "node:assert/strict";
import test from "node:test";
import type { IntlInstance } from "@/shared/i18n/IntlProvider.js";
import enUS from "@/shared/i18n/locales/en-US.js";
import zhCN from "@/shared/i18n/locales/zh-CN.js";
import { resolveChatErrorBannerDisplayMessage } from "./chatErrorBannerMessage.js";
import { resolveSuggestedDefaultSpeed, speedFailureErrorDetail } from "./chatSpeedError.js";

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

test("ChatErrorBanner formats fast-speed rejected and interrupted guidance in zh-CN and en-US", () => {
  const rejectedError = {
    code: "model_request_failed",
    message: "service_tier must be default",
    attribution: {
      source: "provider" as const,
      statusCode: 400,
      speedFailure: {
        requestedSpeed: "fast" as const,
        suggestedSpeed: "default" as const,
        cause: "rejected" as const,
      },
    },
  };
  const interruptedError = {
    code: "model_request_failed",
    message: "SSE stream disconnected",
    attribution: {
      source: "network" as const,
      reason: "stream_idle_timeout",
      speedFailure: {
        requestedSpeed: "ultrafast" as const,
        suggestedSpeed: "standard" as const,
        cause: "interrupted" as const,
      },
    },
  };

  assert.match(
    resolveChatErrorBannerDisplayMessage(rejectedError, makeIntl("zh-CN")),
    /不支持高速档位.*未自动降档.*默认/u,
  );
  assert.match(
    resolveChatErrorBannerDisplayMessage(rejectedError, makeIntl("en-US")),
    /does not support the fast speed tier.*Automatic downgrade is disabled.*Default/u,
  );
  assert.match(
    resolveChatErrorBannerDisplayMessage(interruptedError, makeIntl("zh-CN")),
    /高速档位期间请求中断或失败.*未自动降档.*标准/u,
  );
  assert.match(
    resolveChatErrorBannerDisplayMessage(interruptedError, makeIntl("en-US")),
    /interrupted or failed while using a fast speed tier.*Automatic downgrade is disabled.*Standard/u,
  );

  assert.equal(resolveSuggestedDefaultSpeed(rejectedError), "default");
  assert.equal(resolveSuggestedDefaultSpeed(interruptedError), "standard");

  const detail = speedFailureErrorDetail(interruptedError, "raw-trace");
  assert.match(detail ?? "", /SSE stream disconnected/u);
  assert.match(detail ?? "", /speedFailure\.cause=interrupted/u);
  assert.match(detail ?? "", /speedFailure\.requestedSpeed=ultrafast/u);
  assert.match(detail ?? "", /speedFailure\.suggestedSpeed=standard/u);
});
