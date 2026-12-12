import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatErrorBanner } from "@/features/conversation/components/ChatErrorBanner.js";
import { Button } from "@/components/ui/button.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { normalizeLCodeUiError } from "@/shared/lib/lcodeUiError.js";
import { applyTheme } from "@/styles/useTheme.js";
import "@/styles/index.css";

const params = new URLSearchParams(location.search);
localStorage.setItem("lcode-locale-preference", params.get("locale") ?? "zh-CN");
applyTheme(params.get("theme") === "light" ? "zai-light" : "zai-dark");
const code = "wallet_request_not_supported";
function Fixture() {
  const [mode, setMode] = useState("structured");
  const [copied, setCopied] = useState("");
  const [settingsOpened, setSettingsOpened] = useState(0);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (value: string) => {
        setCopied(value);
      },
    },
  });
  const error = normalizeLCodeUiError({
    code: mode === "code" ? code : "INVALID_REQUEST",
    message:
      mode === "bare"
        ? code
        : mode === "legacy"
          ? `400: ${JSON.stringify({ message: code, type: "invalid_request_error" })}`
          : mode === "unknown"
            ? `Documentation: ${code}`
            : "Provider rejected the model request.",
    detail: `provider_code=${code} status=400 request=fixture-request`,
    ...(mode === "reasoning"
      ? {
          detail: "reasoning.effort rejected",
          attribution: {
            source: "provider",
            modelId: "gpt-6.3-astra",
            statusCode: 400,
            reason: "invalid_request",
            reasoningFailure: { field: "reasoning.effort", requestedLevel: "high" },
          },
        }
      : {}),
    ...(mode === "structured" || mode === "readonly"
      ? {
          attribution: {
            source: "provider",
            reason: "invalid_request",
            statusCode: 400,
            providerErrorCode: code,
          },
        }
      : {}),
  });
  return (
    <LCodeIntlProvider>
      <main className="p-4 space-y-4 text-ui-base">
        <div className="flex flex-wrap gap-2">
          {["structured", "legacy", "bare", "code", "readonly", "unknown", "reasoning"].map(
            (value) => (
              <Button key={value} onClick={() => setMode(value)}>
                {value}
              </Button>
            ),
          )}
        </div>
        <ChatErrorBanner
          error={error}
          onRetry={() => {}}
          onOpenModelSettings={
            mode === "readonly" ? undefined : () => setSettingsOpened((value) => value + 1)
          }
        />
        <output data-testid="settings-opened">{settingsOpened}</output>
        <output hidden data-testid="copied-error">
          {copied}
        </output>
      </main>
    </LCodeIntlProvider>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
