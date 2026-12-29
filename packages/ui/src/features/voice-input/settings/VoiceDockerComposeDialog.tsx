import { useEffect, useState } from "react";
import { CheckIcon, CopyIcon, TerminalSquareIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  VOICE_FUNASR_COMPOSE_FILE_PATH,
  VOICE_FUNASR_DEFAULT_ENDPOINT,
  VOICE_FUNASR_DOCKER_COMPOSE_YML,
} from "../model/voiceInputDockerCompose.js";

export function VoiceDockerComposeDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { intl } = useLCodeIntl();
  const text = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (!open) setCopyState("idle");
  }, [open]);

  const handleCopy = async () => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      setCopyState("failed");
      return;
    }
    try {
      await navigator.clipboard.writeText(VOICE_FUNASR_DOCKER_COMPOSE_YML);
      setCopyState("copied");
      window.setTimeout(() => setCopyState("idle"), 2000);
    } catch {
      setCopyState("failed");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[85vh] overflow-y-auto rounded-xl border-popover-border bg-popover sm:max-w-2xl"
        data-testid="voice-docker-compose-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-ui-lg">
            <TerminalSquareIcon className="size-4 text-foreground-subtle" />
            <span>{text("voiceInput.docker.title")}</span>
          </DialogTitle>
          <DialogDescription className="text-ui-sm leading-5">
            {text("voiceInput.docker.description", {
              path: VOICE_FUNASR_COMPOSE_FILE_PATH,
              endpoint: VOICE_FUNASR_DEFAULT_ENDPOINT,
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="overflow-hidden rounded-xl border border-card-border bg-surface">
          <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3.5 py-2">
            <span className="font-mono text-ui-xs text-foreground-subtle">
              {VOICE_FUNASR_COMPOSE_FILE_PATH}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="voice-docker-copy-button"
              onClick={() => void handleCopy()}
            >
              {copyState === "copied" ? (
                <CheckIcon className="size-3.5 text-success" />
              ) : (
                <CopyIcon className="size-3.5" />
              )}
              <span>
                {text(
                  copyState === "copied" ? "voiceInput.docker.copied" : "voiceInput.docker.copy",
                )}
              </span>
            </Button>
          </div>
          <pre
            className="max-h-96 overflow-auto p-3.5 font-mono text-ui-xs leading-5 text-foreground"
            data-testid="voice-docker-compose-content"
          >
            <code>{VOICE_FUNASR_DOCKER_COMPOSE_YML}</code>
          </pre>
        </div>

        {copyState === "failed" ? (
          <SettingsNotice tone="warning" role="status">
            {text("voiceInput.docker.copyFailed")}
          </SettingsNotice>
        ) : null}

        <SettingsNotice tone="neutral">{text("voiceInput.docker.tip")}</SettingsNotice>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {text("voiceInput.docker.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
