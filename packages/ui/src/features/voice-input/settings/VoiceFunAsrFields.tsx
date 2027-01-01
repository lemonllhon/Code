import { useId } from "react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Label } from "@/components/ui/label.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { editFunAsrUrl, type FunAsrFields } from "./voiceChannelForm.js";

export function VoiceFunAsrFields({
  fields,
  hasSavedToken,
  error,
  onChange,
}: {
  fields: FunAsrFields;
  hasSavedToken: boolean;
  error?: string;
  onChange: (next: FunAsrFields) => void;
}) {
  const { intl } = useLCodeIntl();
  const text = (id: string) => intl.formatMessage({ id });
  const urlId = useId();
  const tokenId = useId();
  const hintId = useId();
  const errorId = useId();
  const issue = fields.rejected ? text(fields.rejected) : error;
  const removing = hasSavedToken && fields.clear && !fields.token;

  return (
    <>
      <div className="min-w-0 space-y-1.5">
        <Label htmlFor={urlId} className="text-ui-sm">
          {text("voiceInput.dialog.funasrUrlLabel")}
        </Label>
        <Input
          id={urlId}
          value={fields.url}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="none"
          aria-invalid={Boolean(issue)}
          aria-describedby={issue ? errorId : hintId}
          onPaste={(event) => {
            // 完整链接直接替换默认地址，防止浏览器撤销时恢复带令牌的原文。
            const link = event.clipboardData.getData("text/plain").trim();
            if (!/^wss?\\?:\/\//i.test(link)) return;
            event.preventDefault();
            onChange(editFunAsrUrl(link, fields));
          }}
          onChange={(event) => onChange(editFunAsrUrl(event.target.value, fields))}
          placeholder={text("voiceInput.dialog.funasrUrlPlaceholder")}
          data-testid="voice-channel-url-input"
          className="font-mono text-ui-base [@media(hover:none)_and_(pointer:coarse)]:text-mobile-input-safe"
        />
        <p id={hintId} className="text-ui-xs leading-5 text-foreground-subtle">
          {text("voiceInput.dialog.funasrUrlHint")}
        </p>
        {issue ? (
          <p
            id={errorId}
            role="alert"
            className="text-ui-xs text-destructive"
            data-testid="voice-channel-url-error"
          >
            {issue}
          </p>
        ) : null}
      </div>
      <div className="min-w-0 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <Label htmlFor={tokenId} className="text-ui-sm">
            {text("voiceInput.dialog.funasrTokenLabel")}
          </Label>
          {fields.token || (hasSavedToken && !removing) ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="voice-funasr-token-clear"
              onClick={() => onChange({ ...fields, token: "", clear: true })}
            >
              {text("voiceInput.dialog.funasrTokenClear")}
            </Button>
          ) : null}
        </div>
        <Input
          id={tokenId}
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          autoCapitalize="none"
          aria-describedby={issue ? errorId : hintId}
          value={fields.token}
          onChange={(event) => onChange({ ...fields, token: event.target.value })}
          data-testid="voice-funasr-token-input"
          className="text-ui-base [@media(hover:none)_and_(pointer:coarse)]:text-mobile-input-safe"
        />
        {hasSavedToken ? (
          <p
            role="status"
            data-testid="voice-funasr-token-status"
            className="text-ui-xs text-foreground-subtle"
          >
            {text(
              removing
                ? "voiceInput.dialog.funasrTokenRemoving"
                : fields.token
                  ? "voiceInput.dialog.funasrTokenReplacing"
                  : "voiceInput.dialog.funasrTokenSaved",
            )}
          </p>
        ) : null}
      </div>
    </>
  );
}
