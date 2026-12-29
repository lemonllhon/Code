import { Button } from "@/components/ui/button.js";
import { Label } from "@/components/ui/label.js";
import { cn } from "@/shared/lib/utils.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { VoiceChannelKind } from "../model/voiceInputTypes.js";
export function VoiceKindSelector({
  kind,
  chooseKind,
}: {
  kind: VoiceChannelKind;
  chooseKind: (next: VoiceChannelKind) => void;
}) {
  const { intl } = useLCodeIntl();
  const text = (id: string) => intl.formatMessage({ id });
  return (
    <>
      {" "}
      <div className="space-y-2">
        <Label className="text-ui-sm">{text("voiceInput.dialog.scopeLabel")}</Label>
        <div className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-surface p-0.5">
          {(["local", "remote"] as const).map((scope) => {
            const active = scope === "local" ? kind === "local" : kind !== "local";
            return (
              <Button
                key={scope}
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={active}
                data-testid={`voice-kind-${scope}`}
                className={cn(
                  "rounded-md text-ui-sm",
                  active && "bg-selected font-medium text-foreground",
                )}
                onClick={() =>
                  chooseKind(scope === "local" ? "local" : kind === "local" ? "funasr" : kind)
                }
              >
                {text(
                  scope === "local"
                    ? "voiceInput.dialog.scopeLocal"
                    : "voiceInput.dialog.scopeRemote",
                )}
              </Button>
            );
          })}
        </div>
      </div>
      {kind !== "local" ? (
        <div className="space-y-2">
          <Label className="text-ui-sm">{text("voiceInput.dialog.remoteTypeLabel")}</Label>
          <div className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-surface p-0.5">
            {(["funasr", "aiProvider"] as const).map((remoteKind) => (
              <Button
                key={remoteKind}
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={kind === remoteKind}
                data-testid={remoteKind === "funasr" ? "voice-remote-funasr" : "voice-remote-ai"}
                className={cn(
                  "rounded-md text-ui-sm",
                  kind === remoteKind && "bg-selected font-medium text-foreground",
                )}
                onClick={() => chooseKind(remoteKind)}
              >
                {text(
                  remoteKind === "funasr"
                    ? "voiceInput.dialog.remoteFunAsr"
                    : "voiceInput.dialog.remoteAiProvider",
                )}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
    </>
  );
}
