// 远程控制「设备与配对」标签页：统一展示实时在线状态、已授权设备（重命名/断开/吊销）与扫码配对入口。
// 所有状态事实来自 Desktop Main（useRemoteControl），组件只维护重命名草稿与确认弹窗局部态。
import { useCallback, useState } from "react";
import { QrCode, RefreshCw, Smartphone } from "lucide-react";
import { REMOTE_CONTROL_DEVICE_NAME_MAX_LENGTH } from "@lcode/shared";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.js";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { logger } from "@/shared/lib/logger.js";
import { startUserAction } from "@/shared/lib/userActionTelemetry.js";
import { SettingsGroupCard } from "@/features/settings/shell/SettingsPageParts.js";
import { StatusDot } from "@/features/settings/shell/StatusDot.js";
import { RemoteControlDeviceRow } from "./RemoteControlDeviceRow.js";
import { RemotePairingPanel } from "./RemotePairingPanel.js";
import type {
  RemoteControlDevice,
  RemoteDeviceRenameResult,
  RemotePairingStateEvent,
} from "./remoteControlBridge.js";

function resolveDeviceStatus(
  device: RemoteControlDevice,
  pairing: RemotePairingStateEvent | null,
): "online" | "reconnecting" | "offline" {
  if (device.status) return device.status;
  const conn = pairing?.connections?.find((item) => item.deviceId === device.deviceId);
  if (!conn) return "offline";
  return conn.connected ? "online" : "reconnecting";
}

interface RemoteControlDevicesPanelProps {
  enabled: boolean;
  canStart: boolean;
  noMirrorTargetHint: string;
  pairing: RemotePairingStateEvent | null;
  pairingUrl: string | null;
  startingPairing: boolean;
  stoppingPairing: boolean;
  devices: RemoteControlDevice[];
  devicesLoading: boolean;
  deviceActionPendingId: string | null;
  canRenameDevice: boolean;
  canDisconnectDevice: boolean;
  onStartPairing: () => Promise<void>;
  onStopPairing: () => Promise<void>;
  onDecidePairing: (requestId: string, accept: boolean, deviceName?: string) => Promise<void>;
  onRefreshDevices: () => Promise<void>;
  onRenameDevice: (deviceId: string, deviceName: string) => Promise<RemoteDeviceRenameResult>;
  onDisconnectDevice: (deviceId: string) => Promise<void>;
  onRevokeDevice: (deviceId: string) => Promise<void>;
}

export function RemoteControlDevicesPanel({
  enabled,
  canStart,
  noMirrorTargetHint,
  pairing,
  pairingUrl,
  startingPairing,
  stoppingPairing,
  devices,
  devicesLoading,
  deviceActionPendingId,
  canRenameDevice,
  canDisconnectDevice,
  onStartPairing,
  onStopPairing,
  onDecidePairing,
  onRefreshDevices,
  onRenameDevice,
  onDisconnectDevice,
  onRevokeDevice,
}: RemoteControlDevicesPanelProps) {
  const { intl } = useLCodeIntl();
  const [devicePendingRevoke, setDevicePendingRevoke] = useState<RemoteControlDevice | null>(null);
  const [renamingDeviceId, setRenamingDeviceId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const onlineCount = devices.filter(
    (device) => resolveDeviceStatus(device, pairing) === "online",
  ).length;

  const beginRename = useCallback((device: RemoteControlDevice) => {
    setRenamingDeviceId(device.deviceId);
    setRenameDraft(device.deviceName?.trim() || "");
  }, []);

  const cancelRename = useCallback(() => {
    setRenamingDeviceId(null);
    setRenameDraft("");
  }, []);

  const commitRename = useCallback(
    async (deviceId: string) => {
      const trimmed = renameDraft.trim();
      if (!trimmed || trimmed.length > REMOTE_CONTROL_DEVICE_NAME_MAX_LENGTH) {
        toast(intl.formatMessage({ id: "settings.remoteControl.devices.renameInvalid" }));
        return;
      }
      const trace = startUserAction({
        featureId: "settings.remoteControl",
        action: "rename_device",
        trigger: "button",
      });
      const result = await onRenameDevice(deviceId, trimmed);
      if (result.success) {
        trace.complete({ resultSource: "platform_result" });
        setRenamingDeviceId(null);
        setRenameDraft("");
        toast(intl.formatMessage({ id: "settings.remoteControl.devices.renamedToast" }));
        return;
      }
      trace.fail({ failureStage: "device_rename_failed" });
      toast(intl.formatMessage({ id: "settings.remoteControl.devices.renameFailed" }));
    },
    [intl, onRenameDevice, renameDraft],
  );

  const handleDisconnectDevice = useCallback(
    async (device: RemoteControlDevice) => {
      const trace = startUserAction({
        featureId: "settings.remoteControl",
        action: "disconnect_device",
        trigger: "button",
      });
      try {
        await onDisconnectDevice(device.deviceId);
        trace.complete({ resultSource: "platform_result" });
        toast(intl.formatMessage({ id: "settings.remoteControl.devices.disconnectedToast" }));
      } catch (error) {
        trace.fail({ failureStage: "device_disconnect_failed" });
        logger.warn("[remote-control] 断开设备连接失败", {
          error: error instanceof Error ? error.message : String(error),
        });
        toast(intl.formatMessage({ id: "settings.remoteControl.devices.disconnectFailed" }));
      }
    },
    [intl, onDisconnectDevice],
  );

  const handleRevokeDevice = useCallback(
    async (device: RemoteControlDevice) => {
      setDevicePendingRevoke(null);
      const trace = startUserAction({
        featureId: "settings.remoteControl",
        action: "revoke_device",
        trigger: "button",
      });
      try {
        await onRevokeDevice(device.deviceId);
        trace.complete({ resultSource: "platform_result" });
        toast(intl.formatMessage({ id: "settings.remoteControl.devices.revokedToast" }));
      } catch (error) {
        trace.fail({ failureStage: "device_revoke_failed" });
        logger.warn("[remote-control] 吊销设备失败", {
          error: error instanceof Error ? error.message : String(error),
        });
        toast(intl.formatMessage({ id: "settings.remoteControl.devices.revokeFailed" }));
      }
    },
    [intl, onRevokeDevice],
  );

  return (
    <div className="space-y-4">
      <SettingsGroupCard
        icon={<Smartphone />}
        title={intl.formatMessage({ id: "settings.remoteControl.devices.section" })}
        action={
          <div className="flex items-center gap-2">
            {onlineCount > 0 ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-0.5 text-ui-xs font-medium text-foreground"
                data-testid="remote-control-devices-online-count"
              >
                <StatusDot tone="green" />
                {intl.formatMessage(
                  { id: "settings.remoteControl.devices.onlineCount" },
                  { count: onlineCount },
                )}
              </span>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={devicesLoading}
              onClick={() => void onRefreshDevices()}
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              {intl.formatMessage({ id: "settings.remoteControl.devices.refresh" })}
            </Button>
          </div>
        }
        footer={intl.formatMessage({ id: "settings.remoteControl.devices.refreshHint" })}
      >
        {devicesLoading ? (
          <div className="px-4 py-6 text-center text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.remoteControl.devices.loading" })}
          </div>
        ) : devices.length === 0 ? (
          <div className="px-4 py-6 text-center text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.remoteControl.devices.empty" })}
          </div>
        ) : (
          devices.map((device) => (
            <RemoteControlDeviceRow
              key={device.deviceId}
              device={device}
              status={resolveDeviceStatus(device, pairing)}
              busy={deviceActionPendingId === device.deviceId}
              isEditing={renamingDeviceId === device.deviceId}
              renameDraft={renameDraft}
              canRenameDevice={canRenameDevice}
              canDisconnectDevice={canDisconnectDevice}
              onRenameDraftChange={setRenameDraft}
              onBeginRename={beginRename}
              onCommitRename={commitRename}
              onCancelRename={cancelRename}
              onDisconnect={handleDisconnectDevice}
              onRequestRevoke={setDevicePendingRevoke}
            />
          ))
        )}
      </SettingsGroupCard>

      <SettingsGroupCard
        icon={<QrCode />}
        title={intl.formatMessage({ id: "settings.remoteControl.pairing.section" })}
      >
        <div className="px-4 py-3.5">
          {enabled ? (
            <RemotePairingPanel
              canStart={canStart}
              noMirrorTargetHint={noMirrorTargetHint}
              pairing={pairing}
              pairingUrl={pairingUrl}
              startingPairing={startingPairing}
              stoppingPairing={stoppingPairing}
              showConnections={false}
              onStart={onStartPairing}
              onStop={onStopPairing}
              onDecide={onDecidePairing}
            />
          ) : (
            <p className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "remoteControl.quick.disabledHint" })}
            </p>
          )}
        </div>
      </SettingsGroupCard>

      <AlertDialog
        open={devicePendingRevoke !== null}
        onOpenChange={(open) => {
          if (!open) setDevicePendingRevoke(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {intl.formatMessage({ id: "settings.remoteControl.devices.revokeConfirmTitle" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {intl.formatMessage(
                { id: "settings.remoteControl.devices.revokeConfirmDescription" },
                {
                  deviceName:
                    devicePendingRevoke?.deviceName?.trim() || devicePendingRevoke?.deviceId || "",
                },
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{intl.formatMessage({ id: "common.cancel" })}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={(event) => {
                event.preventDefault();
                if (devicePendingRevoke) {
                  void handleRevokeDevice(devicePendingRevoke);
                }
              }}
            >
              {intl.formatMessage({ id: "settings.remoteControl.devices.revokeConfirmAction" })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
