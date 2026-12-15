import { Check, LoaderCircle, Pencil, Unplug, X } from "lucide-react";
import { REMOTE_CONTROL_DEVICE_NAME_MAX_LENGTH } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { formatDateTime } from "@/features/settings/automations/automationFormat.js";
import { SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import { StatusDot } from "@/features/settings/shell/StatusDot.js";
import { formatRemoteClientKindLabel } from "./remoteControlClientKindLabel.js";
import type { RemoteControlDevice } from "./remoteControlBridge.js";

interface RemoteControlDeviceRowProps {
  device: RemoteControlDevice;
  status: "online" | "reconnecting" | "offline";
  busy: boolean;
  isEditing: boolean;
  renameDraft: string;
  canRenameDevice: boolean;
  canDisconnectDevice: boolean;
  onRenameDraftChange: (value: string) => void;
  onBeginRename: (device: RemoteControlDevice) => void;
  onCommitRename: (deviceId: string) => Promise<void>;
  onCancelRename: () => void;
  onDisconnect: (device: RemoteControlDevice) => Promise<void>;
  onRequestRevoke: (device: RemoteControlDevice) => void;
}

export function RemoteControlDeviceRow({
  device,
  status,
  busy,
  isEditing,
  renameDraft,
  canRenameDevice,
  canDisconnectDevice,
  onRenameDraftChange,
  onBeginRename,
  onCommitRename,
  onCancelRename,
  onDisconnect,
  onRequestRevoke,
}: RemoteControlDeviceRowProps) {
  const { intl } = useLCodeIntl();
  const tone = status === "online" ? "green" : status === "reconnecting" ? "amber" : "subtle";
  const kindLabel = formatRemoteClientKindLabel(device.clientKind, intl);

  return (
    <SettingsRow
      label={
        isEditing ? (
          <div className="flex min-w-0 items-center gap-1.5">
            <Input
              size="sm"
              maxLength={REMOTE_CONTROL_DEVICE_NAME_MAX_LENGTH}
              value={renameDraft}
              disabled={busy}
              autoFocus
              placeholder={intl.formatMessage({
                id: "settings.remoteControl.devices.renamePlaceholder",
              })}
              data-testid={`remote-control-device-rename-input-${device.deviceId}`}
              className="max-w-xs"
              onChange={(event) => onRenameDraftChange(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void onCommitRename(device.deviceId);
                } else if (event.key === "Escape") {
                  onCancelRename();
                }
              }}
            />
            <Button
              type="button"
              size="sm"
              disabled={busy || !renameDraft.trim()}
              data-testid={`remote-control-device-rename-save-${device.deviceId}`}
              onClick={() => void onCommitRename(device.deviceId)}
            >
              <Check className="size-3.5" aria-hidden="true" />
              {intl.formatMessage({ id: "settings.remoteControl.devices.renameSave" })}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={onCancelRename}
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        ) : (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <StatusDot tone={tone} />
            <span
              className="truncate"
              data-testid={`remote-control-device-name-${device.deviceId}`}
            >
              {device.deviceName?.trim() || device.deviceId}
            </span>
            <span
              className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle"
              data-testid={`remote-control-device-status-${device.deviceId}`}
            >
              {intl.formatMessage({ id: `settings.remoteControl.devices.status.${status}` })}
            </span>
            {kindLabel ? (
              <span className="rounded-md bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                {kindLabel}
              </span>
            ) : null}
          </div>
        )
      }
      description={`${intl.formatMessage({ id: "settings.remoteControl.devices.grantedAt" }, { time: formatDateTime(device.grantedAt) })} · ${intl.formatMessage({ id: "settings.remoteControl.devices.lastSeenAt" }, { time: formatDateTime(device.lastSeenAt) })}`}
      control={
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {canRenameDevice && !isEditing ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              data-testid={`remote-control-device-rename-${device.deviceId}`}
              onClick={() => onBeginRename(device)}
            >
              <Pencil className="size-3.5" aria-hidden="true" />
              {intl.formatMessage({ id: "settings.remoteControl.devices.rename" })}
            </Button>
          ) : null}
          {canDisconnectDevice && status !== "offline" ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              data-testid={`remote-control-device-disconnect-${device.deviceId}`}
              onClick={() => void onDisconnect(device)}
            >
              {busy ? (
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Unplug className="size-3.5" aria-hidden="true" />
              )}
              {intl.formatMessage({ id: "settings.remoteControl.devices.disconnect" })}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={busy}
            data-testid={`remote-control-device-revoke-${device.deviceId}`}
            onClick={() => onRequestRevoke(device)}
          >
            {busy ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" /> : null}
            {intl.formatMessage({ id: "settings.remoteControl.devices.revoke" })}
          </Button>
        </div>
      }
    />
  );
}
