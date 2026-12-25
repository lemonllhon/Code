import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatErrorBanner } from "@/features/conversation/components/ChatErrorBanner.js";
import { ChatApiRetryStatus } from "@/features/composer/toolbar/ToolbarDisplay.js";
import { Button } from "@/components/ui/button.js";
import { LCodeIntlProvider, useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { normalizeLCodeUiError, type LCodeUiError } from "@/shared/lib/lcodeUiError.js";
import { applyTheme } from "@/styles/useTheme.js";
import "@/styles/index.css";

const params = new URLSearchParams(location.search);
localStorage.setItem("lcode-locale-preference", params.get("locale") ?? "zh-CN");
applyTheme(params.get("theme") === "light" ? "zai-light" : "zai-dark");

// 会话的 lastError 直接透传给横幅，保留旧快照中按行拼接的外层错误与重复根因。
const checkoutErrors: Record<string, LCodeUiError> = {
  "checkout-missing": {
    code: "SOURCE_CHECKOUT_MISSING",
    message: "Git worktree not found.",
    detail: "Turn execution failed\nGit worktree not found.\nexit=128",
    underlyingErrorMessage: "Git worktree not found.",
  },
  "checkout-unavailable": {
    code: "SOURCE_CHECKOUT_UNAVAILABLE",
    message: "Unable to verify the Git checkout.",
    detail: "Turn execution failed",
  },
  "checkout-legacy": {
    code: "UNKNOWN",
    message: "Turn execution failed",
    underlyingErrorMessage:
      "Git checkout changed from main to no Git checkout. This session uses main.",
  },
  "checkout-changed": {
    code: "SOURCE_CHECKOUT_CHANGED",
    message: "Git checkout changed from main to feat/login. This session uses main.",
    detail: "Turn execution failed",
  },
  "checkout-detached": {
    code: "UNKNOWN",
    message:
      "Git checkout changed from detached HEAD 0123456789ab to main. This session uses detached HEAD 0123456789ab.",
  },
};

function RetryLabel() {
  const { intl, locale } = useLCodeIntl();
  return (
    <div data-testid="model-retry-progress">
      <ChatApiRetryStatus
        intl={intl}
        locale={locale}
        apiRetry={{
          kind: "api_retry",
          attempt: Number(params.get("retryAttempt") ?? "5"),
          maxRetries: 10,
          retryDelayMs: 1000,
          errorStatus: null,
          error: params.get("retryReason") ?? "fault.runtime.routingUnavailable",
        }}
      />
    </div>
  );
}

function Fixture() {
  const [state, setState] = useState("cooling");
  const [copied, setCopied] = useState("");
  const [recovery, setRecovery] = useState("");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        setCopied(text);
      },
    },
  });
  const codes: Record<string, string> = {
    binding: "binding-blocked",
    busy: "concurrency-full",
    quota: "quota-exhausted",
    "bound-quota": "quota-exhausted",
    dispatch: "dispatch-uncertain",
  };
  const routingCode = codes[state] ?? "route-cooling";
  const invalidRequest = ["boolean-thinking", "other-invalid", "other-protocol"].includes(state);
  const payload = {
    code: state === "missing-model" ? "MODEL_CONFIG_MISSING" : "MODEL_REQUEST_FAILED",
    message: invalidRequest
      ? state === "other-invalid"
        ? "temperature must be a number"
        : "thinking must be boolean"
      : state === "429"
        ? "Upstream HTTP 429"
        : `Connection routing: ${routingCode}`,
    detail: "synthetic turn diagnostic",
    attribution:
      state === "legacy"
        ? undefined
        : invalidRequest
          ? {
              source: "provider",
              reason: "invalid_request",
              statusCode: 400,
              providerKind: state === "other-protocol" ? "anthropic" : "openai-compatible",
              retryDisposition: "terminal",
            }
          : {
              source: state === "429" ? "provider" : "runtime",
              reason:
                state === "429"
                  ? "rate_limited"
                  : codes[state]
                    ? "routing_unavailable"
                    : "route_cooling",
              ...(state === "429"
                ? { statusCode: 429 }
                : {
                    routing: {
                      code: routingCode,
                      phase: "admission",
                      scope: state === "bound-quota" ? "account" : "model",
                      dispatch: state === "dispatch" ? "uncertain" : "unsent",
                      ...(!codes[state]
                        ? {
                            recoveryState:
                              state === "exhausted" || state === "missing-model"
                                ? "cooling"
                                : state,
                          }
                        : {}),
                      ...(state === "cooling" || state === "exhausted" || state === "bound-quota"
                        ? { retryAt: 2000000000000 }
                        : {}),
                    },
                    retryDisposition:
                      state === "binding" || state === "bound-quota"
                        ? "terminal"
                        : state === "exhausted"
                          ? "exhausted"
                          : "retryable",
                    retryBudgetExhausted: state === "exhausted",
                  }),
            },
  };
  // 模拟 continuous 事件和 replayable snapshot 共用的严格归因输入，不在 UI 推断 owner 状态。
  const error =
    checkoutErrors[state] ??
    normalizeLCodeUiError(JSON.parse(JSON.stringify({ data: { lcode: { error: payload } } })));
  return (
    <LCodeIntlProvider>
      <main className="p-4 space-y-4 text-ui-base">
        <RetryLabel />
        <div className="flex flex-wrap gap-2">
          {[
            "cooling",
            "probing",
            "uncertain",
            "exhausted",
            "legacy",
            "busy",
            "binding",
            "quota",
            "bound-quota",
            "dispatch",
            "429",
            "boolean-thinking",
            "other-invalid",
            "other-protocol",
            "missing-model",
            ...Object.keys(checkoutErrors),
          ].map((value) => (
            <Button key={value} data-testid={`state-${value}`} onClick={() => setState(value)}>
              {value}
            </Button>
          ))}
        </div>
        <ChatErrorBanner
          error={error}
          onRetry={() => {}}
          onOpenModelSettings={() => {}}
          sourceCheckoutRecovery={{
            onSwitchBack: (branch) => setRecovery(`switch:${branch}`),
            onAdoptCurrent: () => setRecovery("adopt"),
          }}
        />
        <output data-testid="checkout-recovery" hidden>
          {recovery}
        </output>
        <output data-testid="copied-error" hidden>
          {copied}
        </output>
      </main>
    </LCodeIntlProvider>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
