import { useState } from "react";
import {
  DownloadIcon,
  HardDriveIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Progress } from "@/components/ui/progress.js";
import {
  SettingsNotice,
  SettingsStatusBadge,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type {
  VoiceChannelConfig,
  VoiceInputAdapter,
  VoiceLocalModelEntry,
} from "../model/voiceInputTypes.js";

export function VoiceLocalModelsDialog({
  open,
  models,
  channels,
  adapter,
  onOpenChange,
  onDownload,
  onCancelDownload,
  onDelete,
  onAddAsChannel,
}: {
  open: boolean;
  models: readonly VoiceLocalModelEntry[];
  channels: readonly VoiceChannelConfig[];
  adapter: VoiceInputAdapter | null;
  onOpenChange: (open: boolean) => void;
  onDownload: (model: VoiceLocalModelEntry) => void;
  onCancelDownload: (model: VoiceLocalModelEntry) => void;
  onDelete: (model: VoiceLocalModelEntry) => void;
  onAddAsChannel: (model: VoiceLocalModelEntry) => void;
}) {
  const { intl } = useLCodeIntl();
  const text = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);
  const [notice, setNotice] = useState<string | null>(null);
  const canDownload = Boolean(adapter?.downloadLocalModel);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[85vh] overflow-y-auto rounded-xl border-popover-border bg-popover sm:max-w-xl"
        data-testid="voice-local-models-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-ui-lg">
            <HardDriveIcon className="size-4 text-foreground-subtle" />
            <span>{text("voiceInput.models.title")}</span>
          </DialogTitle>
          <DialogDescription className="text-ui-sm leading-5">
            {text("voiceInput.models.description")}
          </DialogDescription>
        </DialogHeader>

        {!canDownload ? (
          <SettingsNotice tone="warning" role="status">
            {text("voiceInput.models.backendMissing")}
          </SettingsNotice>
        ) : null}

        {notice ? (
          <SettingsNotice tone="warning" role="status">
            {notice}
          </SettingsNotice>
        ) : null}

        <ul className="divide-y divide-border/70 rounded-xl border border-card-border bg-card">
          {models.map((model) => {
            const added = channels.some(
              (channel) => channel.kind === "local" && channel.local?.modelId === model.id,
            );
            const statusTone =
              model.status === "downloaded"
                ? "success"
                : model.status === "downloading"
                  ? "brand"
                  : model.status === "corrupted"
                    ? "destructive"
                    : "neutral";
            return (
              <li
                key={model.id}
                data-testid={`voice-model-row-${model.id}`}
                className="space-y-2.5 p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-ui-base font-medium text-foreground">{model.name}</span>
                      <SettingsStatusBadge tone={statusTone} showDot>
                        {text(`voiceInput.status.${model.status}`)}
                      </SettingsStatusBadge>
                    </div>
                    <p className="text-ui-xs text-foreground-subtle">
                      {text("voiceInput.models.meta", {
                        engine: model.engine,
                        languages: model.languages,
                        size: model.compressedSizeMb,
                        disk: model.estimatedDiskMb,
                      })}
                    </p>
                    {model.noteKey ? (
                      <p className="text-ui-xs leading-5 text-foreground-subtle">
                        {text(model.noteKey)}
                      </p>
                    ) : null}
                  </div>
                </div>

                {model.status === "downloading" ? (
                  <div className="space-y-1">
                    <Progress
                      value={model.progress}
                      aria-label={text("voiceInput.models.progressLabel", {
                        progress: model.progress,
                      })}
                    />
                    <p className="text-ui-xs tabular-nums text-foreground-subtle">
                      {text("voiceInput.models.progressLabel", { progress: model.progress })}
                    </p>
                  </div>
                ) : null}

                {model.error ? <p className="text-ui-xs text-destructive">{model.error}</p> : null}

                <div className="flex flex-wrap items-center gap-2">
                  {model.status === "notDownloaded" || model.status === "corrupted" ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid={`voice-model-download-${model.id}`}
                      onClick={() => {
                        if (!canDownload) {
                          setNotice(text("voiceInput.models.backendMissing"));
                          return;
                        }
                        setNotice(null);
                        onDownload(model);
                      }}
                    >
                      {model.status === "corrupted" ? (
                        <RotateCcwIcon className="size-3.5" />
                      ) : (
                        <DownloadIcon className="size-3.5" />
                      )}
                      <span>
                        {text(
                          model.status === "corrupted"
                            ? "voiceInput.models.retry"
                            : "voiceInput.models.download",
                        )}
                      </span>
                    </Button>
                  ) : null}

                  {model.status === "downloading" ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid={`voice-model-cancel-${model.id}`}
                      onClick={() => onCancelDownload(model)}
                    >
                      <XIcon className="size-3.5" />
                      <span>{text("voiceInput.models.cancel")}</span>
                    </Button>
                  ) : null}

                  {model.status === "downloaded" ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="hover:text-destructive"
                      data-testid={`voice-model-delete-${model.id}`}
                      onClick={() => onDelete(model)}
                    >
                      <Trash2Icon className="size-3.5" />
                      <span>{text("voiceInput.models.delete")}</span>
                    </Button>
                  ) : null}

                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={added}
                    data-testid={`voice-model-add-${model.id}`}
                    onClick={() => onAddAsChannel(model)}
                  >
                    <PlusIcon className="size-3.5" />
                    <span>
                      {text(
                        added
                          ? "voiceInput.models.addedAsChannel"
                          : "voiceInput.models.useAsChannel",
                      )}
                    </span>
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {text("voiceInput.models.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
