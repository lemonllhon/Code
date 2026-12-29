import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  DownloadIcon,
  GripVerticalIcon,
  RefreshCwIcon,
  Settings2Icon,
  Trash2Icon,
} from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import {
  SettingsStatusBadge,
  type SettingsTone,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import {
  formatVoiceProbeTime,
  voiceFailureLabel,
  getChannelRecipientLabel,
  isChannelCooldownActive,
  isChannelProbeFresh,
  isRemoteVoiceChannel,
} from "../model/voiceInputDefaults.js";
import type { VoiceChannelConfig, VoiceLocalModelEntry } from "../model/voiceInputTypes.js";

function resolveStatusDisplay(
  channel: VoiceChannelConfig,
  model: VoiceLocalModelEntry | undefined,
  text: (id: string, values?: Record<string, string | number>) => string,
): { tone: SettingsTone; label: string; detail?: string } {
  if (channel.kind === "local" && model && model.status !== "downloaded") {
    if (model.status === "downloading") {
      return { tone: "brand", label: text("voiceInput.status.downloading") };
    }
    if (model.status === "corrupted") {
      return {
        tone: "destructive",
        label: text("voiceInput.status.corrupted"),
        detail: voiceFailureLabel(model.error, text),
      };
    }
    if (model.status === "deleting") {
      return { tone: "neutral", label: text("voiceInput.status.deleting") };
    }
    return {
      tone: "neutral",
      label: text("voiceInput.status.notDownloaded"),
      detail: text("voiceInput.row.modelMissing"),
    };
  }
  if (isRemoteVoiceChannel(channel.kind) && !channel.remoteConsentAccepted) {
    return {
      tone: "warning",
      label: text("voiceInput.status.consentRequired"),
    };
  }
  if (isChannelCooldownActive(channel)) {
    return {
      tone: "warning",
      label: text("voiceInput.status.coolingDown"),
      detail: voiceFailureLabel(channel.probe.reason, text),
    };
  }
  if (channel.probe.status === "probing") {
    return { tone: "brand", label: text("voiceInput.status.probing") };
  }
  if (isChannelProbeFresh(channel)) {
    return { tone: "success", label: text("voiceInput.status.passed") };
  }
  if (channel.probe.status === "passed") {
    return {
      tone: "warning",
      label: text("voiceInput.status.untested"),
      detail: text("voiceInput.row.staleProbe"),
    };
  }
  if (channel.probe.status === "unavailable") {
    return {
      tone: "destructive",
      label: text("voiceInput.status.unavailable"),
      detail: voiceFailureLabel(channel.probe.reason, text),
    };
  }
  if (channel.probe.status === "failed") {
    return {
      tone: "destructive",
      label: text("voiceInput.status.failed"),
      detail: voiceFailureLabel(channel.probe.reason, text),
    };
  }
  return { tone: "neutral", label: text("voiceInput.status.untested") };
}

export function VoiceInputChannelRow({
  channel,
  index,
  total,
  isEffectivePrimary,
  model,
  sortingDisabled,
  onMove,
  onProbe,
  onConfigure,
  onOpenModels,
  onToggleEnabled,
  onRemove,
}: {
  channel: VoiceChannelConfig;
  index: number;
  total: number;
  isEffectivePrimary: boolean;
  model?: VoiceLocalModelEntry;
  sortingDisabled: boolean;
  onMove: (from: number, to: number) => void;
  onProbe: (channel: VoiceChannelConfig) => void;
  onConfigure: (channel: VoiceChannelConfig) => void;
  onOpenModels: () => void;
  onToggleEnabled: (channel: VoiceChannelConfig, enabled: boolean) => void;
  onRemove: (channelId: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const text = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: channel.id, disabled: sortingDisabled });

  const status = resolveStatusDisplay(channel, model, text);
  const recipient = getChannelRecipientLabel(channel);
  const probeTime = formatVoiceProbeTime(channel.probe.testedAt);
  const isProbing = channel.probe.status === "probing";
  const needsDownload = channel.kind === "local" && model && model.status !== "downloaded";
  const canRetry = channel.probe.status === "failed" || channel.probe.status === "unavailable";
  const isRemote = isRemoteVoiceChannel(channel.kind);
  const needsConsent = isRemote && !channel.remoteConsentAccepted;

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      data-testid={`voice-channel-row-${channel.id}`}
      className={cn(
        "border-t border-border/70 px-4 py-3 first:border-t-0 transition-colors",
        isDragging && "relative z-10 rounded-lg bg-selected shadow-md",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-start gap-2.5 sm:items-center">
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            ref={setActivatorNodeRef}
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={sortingDisabled}
            className="touch-none cursor-grab text-foreground-subtlest active:cursor-grabbing"
            aria-label={text("voiceInput.row.drag", { name: channel.name })}
            data-testid={`voice-channel-drag-${channel.id}`}
            {...attributes}
            {...listeners}
          >
            <GripVerticalIcon className="size-4" />
          </Button>
          <span
            aria-hidden="true"
            className={cn(
              "inline-flex size-6 items-center justify-center rounded-md border text-ui-xs font-medium tabular-nums",
              isEffectivePrimary
                ? "border-brand/35 bg-brand/10 text-brand"
                : "border-border bg-surface text-foreground-subtle",
            )}
          >
            {index + 1}
          </span>
        </div>

        <div className="min-w-0 flex-1 basis-48 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="min-w-0 truncate text-ui-base font-medium text-foreground">
              {channel.name}
            </span>
            <span className="shrink-0 rounded-md border border-border/80 bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
              {text(`voiceInput.kind.${channel.kind}`)}
            </span>
            <SettingsStatusBadge tone={status.tone} showDot>
              {status.label}
            </SettingsStatusBadge>
            {channel.kind === "aiProvider" ? (
              <SettingsStatusBadge tone="neutral">
                {text("voiceInput.status.batchOnly")}
              </SettingsStatusBadge>
            ) : null}
            {!channel.allowAsFallback ? (
              <SettingsStatusBadge tone="neutral">
                {text("voiceInput.status.primaryOnly")}
              </SettingsStatusBadge>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-ui-xs text-foreground-subtle">
            <span className="min-w-0 break-all font-mono">{recipient}</span>
            {!needsDownload && probeTime ? (
              <span className="shrink-0 tabular-nums">
                {text("voiceInput.row.lastProbe", { time: probeTime })}
              </span>
            ) : null}
            {!needsDownload && typeof channel.probe.latencyMs === "number" ? (
              <span className="shrink-0 tabular-nums">
                {text("voiceInput.row.latency", { ms: channel.probe.latencyMs })}
              </span>
            ) : null}
            {isRemote && channel.remoteConsentAccepted ? (
              <span className="shrink-0 text-success">
                {text("voiceInput.row.revokeConsentHint")}
              </span>
            ) : null}
          </div>

          {status.detail ? (
            <p className="text-ui-xs leading-5 text-warning [overflow-wrap:anywhere]">
              {status.detail}
            </p>
          ) : null}
        </div>

        <div className="flex w-full shrink-0 flex-wrap items-center justify-start gap-1.5 sm:w-auto sm:justify-end">
          {needsDownload ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenModels}
              data-testid={`voice-channel-download-${channel.id}`}
            >
              <DownloadIcon className="size-3.5" />
              <span>{text("voiceInput.row.download")}</span>
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isProbing}
              onClick={() => onProbe(channel)}
              data-testid={`voice-channel-probe-${channel.id}`}
            >
              <RefreshCwIcon className={cn("size-3.5", isProbing && "animate-spin")} />
              <span>{text(canRetry ? "voiceInput.row.retryProbe" : "voiceInput.row.probe")}</span>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onConfigure(channel)}
            data-testid={`voice-channel-edit-${channel.id}`}
          >
            <Settings2Icon className="size-3.5" />
            <span>{text("voiceInput.row.configure")}</span>
          </Button>
          <div className="flex items-center gap-0.5 rounded-md border border-border/70 bg-surface/50 p-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={sortingDisabled || index === 0}
              onClick={() => onMove(index, index - 1)}
              aria-label={text("voiceInput.row.moveUp", { name: channel.name })}
              data-testid={`voice-channel-up-${channel.id}`}
            >
              <ArrowUpIcon className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={sortingDisabled || index === total - 1}
              onClick={() => onMove(index, index + 1)}
              aria-label={text("voiceInput.row.moveDown", { name: channel.name })}
              data-testid={`voice-channel-down-${channel.id}`}
            >
              <ArrowDownIcon className="size-3.5" />
            </Button>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => onRemove(channel.id)}
            aria-label={text("voiceInput.row.delete")}
            className="text-foreground-subtle hover:text-destructive"
            data-testid={`voice-channel-delete-${channel.id}`}
          >
            <Trash2Icon className="size-3.5" />
          </Button>
          <div className="flex items-center gap-1.5 pl-1">
            <Switch
              checked={channel.enabled}
              aria-label={text("voiceInput.row.enableToggle", { name: channel.name })}
              data-testid={`voice-channel-toggle-${channel.id}`}
              onCheckedChange={(checked) => {
                if (checked && needsConsent) {
                  onConfigure(channel);
                  return;
                }
                onToggleEnabled(channel, checked);
              }}
            />
          </div>
        </div>
      </div>
    </li>
  );
}
