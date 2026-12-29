import { MicIcon, SquareIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";

export function VoiceInputMicButton({
  active,
  hasAvailableService,
  disabled,
  onClick,
}: {
  active: boolean;
  hasAvailableService: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const { intl } = useLCodeIntl();
  const label = intl.formatMessage({
    id: active
      ? "voiceInput.composer.micStop"
      : hasAvailableService
        ? "voiceInput.composer.micStart"
        : "voiceInput.composer.micSetup",
  });

  return (
    <ControlHintTooltip title={label} shortcut={active ? "Esc" : undefined}>
      <Button
        type="button"
        variant={active ? "secondary" : "ghost"}
        size="icon-md"
        disabled={disabled && !active}
        aria-label={label}
        aria-pressed={active}
        data-testid="voice-input-mic-button"
        onClick={onClick}
        className={cn(
          "cursor-pointer rounded-lg text-foreground-subtle transition-colors hover:bg-surface-hover hover:text-foreground",
          active &&
            "border border-brand/40 bg-brand/12 text-brand hover:bg-brand/18 hover:text-brand",
        )}
      >
        {active ? <SquareIcon className="size-3.5 fill-current" /> : <MicIcon className="size-4" />}
        <span className="sr-only">{label}</span>
      </Button>
    </ControlHintTooltip>
  );
}
