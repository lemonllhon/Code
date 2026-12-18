import { Check, Copy, ExternalLink } from "lucide-react";
import type { ProviderAuthorization } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import type { useProviderAccounts } from "@/features/settings/providers/hooks/useProviderAccounts.js";
import { parseSafeAuthorizationUrl } from "@/features/settings/providers/hooks/providerAuthorizationUrl.js";
import { extractAuthorizationDeviceCode } from "./providerAuthorizationCopy.js";

export function ProviderAuthorizationPendingActions({
  channelId,
  attempt,
  instructions,
  code,
  setCode,
  busy,
  accounts,
  message,
}: {
  channelId: string;
  attempt: ProviderAuthorization;
  instructions: string | undefined;
  code: string;
  setCode: (value: string) => void;
  busy: boolean;
  accounts: ReturnType<typeof useProviderAccounts>;
  message: (key: string) => string;
}) {
  const safeUrl = parseSafeAuthorizationUrl(attempt.url);
  const deviceCode = extractAuthorizationDeviceCode(channelId, attempt.instructions);
  const acceptsManualInput = attempt.method === "code" || Boolean(attempt.canPasteCallback);
  const inputLabelKey =
    attempt.method === "code"
      ? channelId === "dumate"
        ? "cookie"
        : channelId === "aws-quick"
          ? "callbackAddress"
          : "code"
      : channelId === "claude"
        ? "optionalCallbackOrCode"
        : "optionalCallbackAddress";
  const inputPlaceholder =
    attempt.method !== "code" && attempt.canPasteCallback
      ? channelId === "claude"
        ? "http://localhost:.../callback?... / code#state"
        : "http://127.0.0.1:..."
      : undefined;

  return (
    <div className="space-y-3" data-testid="oauth-authorization-pending">
      <p role="status" className="text-ui-base text-foreground-subtle">
        {message("waiting")}
      </p>
      {instructions ? (
        <p className="whitespace-pre-wrap break-words text-ui-base">{instructions}</p>
      ) : null}
      {safeUrl ? (
        <div className="min-w-0 space-y-2">
          <div className="min-w-0 rounded-md border border-border bg-surface px-2.5 py-1.5">
            <code
              data-testid="oauth-authorization-url"
              title={safeUrl}
              className="block min-w-0 select-all truncate font-mono text-ui-sm text-foreground-subtle"
            >
              {safeUrl}
            </code>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="oauth-copy-link"
              onClick={() => void accounts.copyLink(safeUrl)}
            >
              {accounts.copiedKind === "link" ? (
                <Check className="size-3.5" aria-hidden="true" />
              ) : (
                <Copy className="size-3.5" aria-hidden="true" />
              )}
              {message(accounts.copiedKind === "link" ? "linkCopied" : "copyLink")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => accounts.openBrowser(safeUrl)}
            >
              <ExternalLink className="size-3.5" aria-hidden="true" />
              {message("openBrowser")}
            </Button>
            {deviceCode ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="oauth-copy-device-code"
                onClick={() => void accounts.copyDeviceCode(deviceCode)}
              >
                {accounts.copiedKind === "code" ? (
                  <Check className="size-3.5" aria-hidden="true" />
                ) : (
                  <Copy className="size-3.5" aria-hidden="true" />
                )}
                {message(accounts.copiedKind === "code" ? "deviceCodeCopied" : "copyDeviceCode")}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (acceptsManualInput && code.trim() && !busy) {
            void accounts.complete(code.trim());
            setCode("");
          }
        }}
      >
        {acceptsManualInput ? (
          <label className="block space-y-1.5 text-ui-base">
            <span>{message(inputLabelKey)}</span>
            <Input
              type={channelId === "dumate" ? "password" : "text"}
              aria-label={message(inputLabelKey)}
              placeholder={inputPlaceholder}
              value={code}
              onChange={(event) => setCode(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              className="[@media(pointer:coarse)]:text-mobile-input-safe"
            />
          </label>
        ) : null}
        {/* 窄屏允许换行；英文完成按钮较长时，取消动作不能被弹框裁掉。 */}
        <div className="flex flex-wrap items-center gap-3">
          {acceptsManualInput ? (
            <Button type="submit" size="sm" className="max-sm:px-1" disabled={busy || !code.trim()}>
              {message("complete")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="max-sm:px-1"
            disabled={accounts.busy === "cancel"}
            onClick={() => void accounts.cancel()}
          >
            {message("cancel")}
          </Button>
        </div>
      </form>
    </div>
  );
}
