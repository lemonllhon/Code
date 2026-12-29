import { AlertTriangleIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getChannelRecipientLabel } from "../model/voiceInputDefaults.js";
import type { VoiceChannelConfig } from "../model/voiceInputTypes.js";

export function VoicePaidProbeConfirmDialog({
  channel,
  onCancel,
  onConfirm,
}: {
  channel: VoiceChannelConfig | null;
  onCancel: () => void;
  onConfirm: (channel: VoiceChannelConfig) => void;
}) {
  const { intl } = useLCodeIntl();
  const text = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);

  return (
    <Dialog open={channel !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent
        className="rounded-xl border-popover-border bg-popover sm:max-w-md"
        data-testid="voice-paid-probe-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-ui-lg">
            <AlertTriangleIcon className="size-4 text-warning" />
            <span>{text("voiceInput.paidProbe.title")}</span>
          </DialogTitle>
          <DialogDescription className="text-ui-sm leading-5 [overflow-wrap:anywhere]">
            {channel
              ? text("voiceInput.paidProbe.description", {
                  name: channel.name,
                  recipient: getChannelRecipientLabel(channel),
                })
              : ""}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            {text("voiceInput.paidProbe.cancel")}
          </Button>
          <Button
            type="button"
            data-testid="voice-paid-probe-confirm"
            onClick={() => {
              if (channel) onConfirm(channel);
            }}
          >
            {text("voiceInput.paidProbe.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
