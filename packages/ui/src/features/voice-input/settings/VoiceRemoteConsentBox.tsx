import { useId } from "react";
import { ShieldAlertIcon } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function VoiceRemoteConsentBox({
  recipientPreview,
  accepted,
  onAcceptedChange,
}: {
  recipientPreview: string;
  accepted: boolean;
  onAcceptedChange: (accepted: boolean) => void;
}) {
  const { intl } = useLCodeIntl();
  const text = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);
  const consentId = useId();

  return (
    <div className="space-y-2 rounded-lg border border-warning/35 bg-warning/10 p-3">
      <div className="flex items-start gap-2">
        <ShieldAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />
        <div className="min-w-0 space-y-1">
          <p className="text-ui-sm font-medium text-foreground">
            {text("voiceInput.dialog.consentTitle")}
          </p>
          <p className="text-ui-xs leading-5 text-foreground-subtle [overflow-wrap:anywhere]">
            {text("voiceInput.dialog.consentBody", { recipient: recipientPreview })}
          </p>
        </div>
      </div>
      <label
        htmlFor={consentId}
        className="flex cursor-pointer items-center gap-2 pt-0.5 text-ui-xs font-medium text-foreground"
      >
        <Checkbox
          id={consentId}
          checked={accepted}
          data-testid="voice-remote-consent-checkbox"
          onCheckedChange={(checked) => onAcceptedChange(checked === true)}
        />
        <span>{text("voiceInput.dialog.consentCheckbox")}</span>
      </label>
      {!accepted ? (
        <p className="text-ui-xs text-warning">{text("voiceInput.dialog.consentRequiredHint")}</p>
      ) : null}
    </div>
  );
}
