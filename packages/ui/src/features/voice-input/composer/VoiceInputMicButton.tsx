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
  onCancel,
}: {
  active: boolean;
  hasAvailableService: boolean;
  disabled?: boolean;
  onClick: () => void;
  onCancel?: () => void;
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
    <div className="flex shrink-0 items-center gap-1">
      {active && onCancel ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="voice-input-cancel-button"
          onClick={onCancel}
          className="h-8 cursor-pointer px-2 text-ui-xs text-foreground-subtle hover:text-foreground"
        >
          {intl.formatMessage({ id: "voiceInput.composer.cancel" })}
        </Button>
      ) : null}
      <ControlHintTooltip title={label} shortcut={active ? "Esc" : undefined}>
        <Button
          type="button"
          variant={active ? "default" : "ghost"}
          size="icon-md"
          disabled={disabled && !active}
          aria-label={label}
          aria-pressed={active}
          data-testid="voice-input-mic-button"
          onClick={onClick}
          className={cn(
            "cursor-pointer rounded-lg transition-colors",
            active
              ? "bg-brand text-foreground-inverse hover:bg-brand/85"
              : "text-foreground-subtle hover:bg-surface-hover hover:text-foreground",
          )}
        >
          {active ? (
            <SquareIcon className="size-3.5 fill-current" />
          ) : (
            <MicIcon className="size-4" />
          )}
          <span className="sr-only">{label}</span>
        </Button>
      </ControlHintTooltip>
    </div>
  );
}
