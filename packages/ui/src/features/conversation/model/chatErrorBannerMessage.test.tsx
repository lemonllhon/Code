import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DialogHeader } from "@/components/ui/dialog.js";
import type { IntlInstance } from "@/shared/i18n/IntlProvider.js";
import enUS from "@/shared/i18n/locales/en-US.js";
import zhCN from "@/shared/i18n/locales/zh-CN.js";
import { normalizeLCodeUiError } from "@/shared/lib/lcodeUiError.js";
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

test("worktree binding errors explain how to recover the task directory before resending", () => {
  for (const [kind, zh, en] of [
    [
      "branch-changed",
      /工作树目录.*切回登记的分支.*重新发送/u,
      /worktree directory.*registered branch.*send again/iu,
    ],
    ["missing", /恢复.*工作树目录/u, /restore.*worktree directory/iu],
    ["ownership-changed", /Git 登记.*目录归属/u, /Git registration.*ownership/iu],
    ["unavailable", /无法检查.*工作树/u, /check.*worktree/iu],
  ] as const) {
    const error = { code: `guard.worktreeBinding.${kind}`, message: "Send failed" };
    assert.match(resolveChatErrorBannerDisplayMessage(error, makeIntl("zh-CN")), zh);
    assert.match(resolveChatErrorBannerDisplayMessage(error, makeIntl("en-US")), en);
  }
});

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

test("reasoning-only continuation guidance uses the structured code for live and saved errors", () => {
  const attribution = {
    source: "provider",
    reason: "empty_model_response",
    providerErrorCode: "reasoning_only_response",
  };
  for (const payload of [
    { message: "Turn execution failed", data: { lcode: { error: { attribution } } } },
    { message: "Model returned no text", attribution },
  ]) {
    const error = normalizeLCodeUiError(payload);
    const zh = resolveChatErrorBannerDisplayMessage(error, makeIntl("zh-CN"));
    const en = resolveChatErrorBannerDisplayMessage(error, makeIntl("en-US"));
    assert.match(zh, /续写一次.*正文.*工具.*核对.*继续/u);
    assert.match(en, /once.*text.*tool.*review.*continu/iu);
    assert.doesNotMatch(zh + en, /重发|登录|sign in|send again|token/iu);
  }
});

test("blank stop guidance needs the structured continuation error, including restored errors", () => {
  const attribution = {
    source: "provider",
    reason: "empty_model_response",
    providerErrorCode: "blank_stop_response",
  };
  for (const payload of [
    { message: "Turn execution failed", data: { lcode: { error: { attribution } } } },
    { message: "Model returned no text", attribution },
  ]) {
    const error = normalizeLCodeUiError(payload);
    assert.match(
      resolveChatErrorBannerDisplayMessage(error, makeIntl("zh-CN")),
      /自动续写一次.*未返回有效内容.*进度已保留.*继续/u,
    );
    assert.match(
      resolveChatErrorBannerDisplayMessage(error, makeIntl("en-US")),
      /no usable content.*one automatic continuation.*progress.*saved.*continue/iu,
    );
  }
  assert.equal(
    resolveChatErrorBannerDisplayMessage(
      { code: "ModelError", message: "blank_stop_response" },
      makeIntl("en-US"),
    ),
    "blank_stop_response",
  );
});

test("legacy empty responses do not imply a continuation, login failure or safe replay", () => {
  const error = {
    code: "InvalidModelResponse",
    message: "Model returned no text, no tool calls, and no usage before completing the turn.",
    attribution: { reason: "empty_model_response" },
  };
  assert.equal(
    resolveChatErrorBannerDisplayMessage(error, makeIntl("zh-CN")),
    "模型未返回任何内容。",
  );
  assert.equal(
    resolveChatErrorBannerDisplayMessage(error, makeIntl("en-US")),
    "The model returned no content.",
  );
});

test("U02: DialogHeader reserves pr-8 right clearance for DialogContent close button", () => {
  const html = renderToStaticMarkup(<DialogHeader>Error title</DialogHeader>);
  assert.match(html, /class="[^"]*\bpr-8\b[^"]*"/u);
});
