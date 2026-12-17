// 远程控制设置段（基础设置）：顶部常驻状态头栏 + 三标签页（设备与配对 / 服务配置 / 安全策略）。
// 配置/配对状态/设备列表的唯一所有者是 Desktop Main（cfworker-remote/PROTOCOL.md §6.3/§12），
// Renderer 经 useRemoteControl（remoteControlBridge 能力面）读写，不触碰 window.lcode。
import { useCallback, useMemo, useState } from "react";
import { LoaderCircle, MonitorSmartphone, Play, Square } from "lucide-react";
import { isDefaultRemoteControlWorkerBaseUrl } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { toast } from "@/components/ui/toast.js";
import { usePlatform } from "@/shared/hooks/usePlatform.js";
import { useRemoteControl } from "@/features/settings/remote-control/hooks/useRemoteControl.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { logger } from "@/shared/lib/logger.js";
import { startUserAction } from "@/shared/lib/userActionTelemetry.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import { StatusDot } from "@/features/settings/shell/StatusDot.js";
import { RemoteControlConnectionSettings } from "./RemoteControlConnectionSettings.js";
import { RemoteControlDevicesPanel } from "./RemoteControlDevicesPanel.js";
import { RemoteControlSecuritySettings } from "./RemoteControlSecuritySettings.js";
import {
  buildRemotePairingMirrorTarget,
  type RemotePairingStartResult,
} from "./remoteControlBridge.js";
import type { RemoteControlMirrorWorkspace } from "./MobileRemoteControlPanel.js";

const REMOTE_CONTROL_TAB_TRIGGER_CLASS =
  "min-h-7 flex-none rounded-lg border border-transparent bg-transparent px-3 py-1 text-ui-sm font-medium text-foreground-subtle data-active:border-border/70 data-active:bg-selected data-active:text-foreground data-active:shadow-none";

export interface RemoteControlSettingsSectionProps {
  mirrorWorkspace?: RemoteControlMirrorWorkspace;
}

export function RemoteControlSettingsSection({
  mirrorWorkspace,
}: RemoteControlSettingsSectionProps = {}) {
  const { intl } = useLCodeIntl();
  const platform = usePlatform();
  const [tab, setTab] = useState("devices");
  const {
    bridge,
    config,
    configLoading,
    configSaving,
    pairing,
    pairingUrl,
    startingPairing,
    stoppingPairing,
    devices,
    devicesLoading,
    deviceActionPendingId,
    testingConnection,
    updatingGatewayAction,
    refreshDevices,
    saveConfig,
    startPairing,
    stopPairing,
    decidePairing,
    renameDevice,
    disconnectDevice,
    revokeDevice,
    testConnection,
    updateGateway,
    canRenameDevice,
    canDisconnectDevice,
    canUpdateGateway,
  } = useRemoteControl(platform);

  const mirrorTarget = useMemo(
    () => buildRemotePairingMirrorTarget(mirrorWorkspace ?? {}),
    [mirrorWorkspace],
  );
  const canStart = mirrorTarget !== null;

  const handleStartPairing = useCallback(async () => {
    const trace = startUserAction({
      featureId: "settings.remoteControl",
      action: "pairing_start",
      trigger: "button",
    });
    const result: RemotePairingStartResult | null = await startPairing(
      mirrorTarget ? { target: mirrorTarget } : undefined,
    );
    if (!result) {
      trace.fail({ failureStage: "capability_missing" });
      return;
    }
    if (result.success) {
      trace.complete({ resultSource: "platform_result" });
      return;
    }
    trace.fail({ failureStage: "pairing_start_failed" });
    toast(
      intl.formatMessage(
        { id: "settings.remoteControl.pairing.startFailed" },
        { error: result.error },
      ),
    );
  }, [intl, mirrorTarget, startPairing]);

  const handleStopPairing = useCallback(async () => {
    const trace = startUserAction({
      featureId: "settings.remoteControl",
      action: "pairing_stop",
      trigger: "button",
    });
    try {
      await stopPairing();
      trace.complete({ resultSource: "platform_result" });
    } catch (error) {
      trace.fail({ failureStage: "pairing_stop_failed" });
      logger.warn("[remote-control] 停止配对失败", {
        error: error instanceof Error ? error.message : String(error),
      });
      toast(intl.formatMessage({ id: "settings.remoteControl.pairing.stopFailed" }));
    }
  }, [intl, stopPairing]);

  const handleDecidePairing = useCallback(
    async (requestId: string, accept: boolean, deviceName?: string) => {
      const trace = startUserAction({
        featureId: "settings.remoteControl",
        action: "pairing_decide",
        trigger: "button",
      });
      try {
        await decidePairing(requestId, accept, deviceName);
        trace.complete({ resultSource: "platform_result" });
      } catch (error) {
        trace.fail({ failureStage: "pairing_decide_failed" });
        logger.warn("[remote-control] 配对裁决提交失败", {
          error: error instanceof Error ? error.message : String(error),
        });
        toast(intl.formatMessage({ id: "settings.remoteControl.pairing.decideFailed" }));
      }
    },
    [decidePairing, intl],
  );

  const handleEnabledChange = useCallback(
    async (enabled: boolean) => {
      if (!config) return;
      if (
        enabled &&
        !(
          config.workerBaseUrl &&
          (isDefaultRemoteControlWorkerBaseUrl(config.workerBaseUrl) || config.hasAccessKey)
        )
      ) {
        toast(intl.formatMessage({ id: "settings.remoteControl.enable.missingPrerequisites" }));
        setTab("service");
        return;
      }
      const trace = startUserAction({
        featureId: "settings.remoteControl",
        action: "toggle_enable",
        trigger: "switch",
      });
      const result = await saveConfig({ enabled });
      if (result.success) {
        trace.complete({
          resultSource: "platform_result",
          stateAfter: enabled ? "enabled" : "disabled",
        });
        toast(
          intl.formatMessage({
            id: enabled
              ? "settings.remoteControl.enable.enabledToast"
              : "settings.remoteControl.enable.disabledToast",
          }),
        );
        // 打开主开关后若具备镜像目标且当前未在监听，自动开启房间并生成二维码，避免二次跳转操作。
        if (
          enabled &&
          mirrorTarget &&
          (!pairing || pairing.state === "stopped" || pairing.state === "error")
        ) {
          void startPairing({ target: mirrorTarget });
        }
        return;
      }
      trace.fail({ failureStage: "settings_commit" });
      toast(
        result.error
          ? intl.formatMessage(
              { id: "settings.remoteControl.config.saveFailedWithReason" },
              { error: result.error },
            )
          : intl.formatMessage({ id: "settings.remoteControl.config.saveFailed" }),
      );
    },
    [config, intl, mirrorTarget, pairing, saveConfig, startPairing],
  );

  if (!bridge) {
    // 分区只在桌面注册；走到这里说明当前桌面的 preload 版本还早于远程控制能力，
    // 按既有设置段的 desktopOnly 形态提示，而不是渲染一组点了没反应的控件。
    return (
      <SettingsNotice tone="neutral" role="note">
        {intl.formatMessage({ id: "settings.remoteControl.unavailable" })}
      </SettingsNotice>
    );
  }

  const onlineDevices = (pairing?.connections ?? []).filter((item) => item.connected);
  const pendingCount = (
    pairing?.pendingDevices ?? (pairing?.pendingDevice ? [pairing.pendingDevice] : [])
  ).length;
  const isListening = Boolean(
    pairing && !["stopped", "error"].includes(pairing.state) && config?.enabled,
  );
  const statusTone = !config?.enabled
    ? "subtle"
    : onlineDevices.length > 0
      ? "green"
      : pairing?.state === "error"
        ? "red"
        : isListening
          ? "amber"
          : "subtle";

  const statusSummary = !config?.enabled
    ? intl.formatMessage({ id: "settings.remoteControl.enable.description" })
    : onlineDevices.length > 0
      ? intl.formatMessage(
          { id: "settings.remoteControl.devices.onlineSummary" },
          {
            count: onlineDevices.length,
            names: onlineDevices
              .map(
                (item) =>
                  item.deviceName?.trim() ||
                  intl.formatMessage({ id: "settings.remoteControl.pairing.unknownDevice" }),
              )
              .join("、"),
          },
        )
      : pairing?.state && pairing.state !== "stopped"
        ? intl.formatMessage({ id: `remoteControl.quick.status.${pairing.state}` })
        : intl.formatMessage({ id: "settings.remoteControl.pairing.idleDescription" });

  return (
    <div className="space-y-4">
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3"
        data-testid="remote-control-status-header"
      >
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-surface">
            <MonitorSmartphone className="size-4 text-foreground" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-ui-base font-semibold text-foreground">
                {intl.formatMessage({ id: "settings.remoteControl.enable.title" })}
              </span>
              <StatusDot tone={statusTone} />
            </div>
            <p className="mt-0.5 truncate text-ui-sm text-foreground-subtle">{statusSummary}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          {config?.enabled ? (
            isListening ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={stoppingPairing}
                onClick={() => void handleStopPairing()}
              >
                {stoppingPairing ? (
                  <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Square className="size-3.5" aria-hidden="true" />
                )}
                {intl.formatMessage({ id: "settings.remoteControl.pairing.stop" })}
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={startingPairing || !canStart}
                onClick={() => void handleStartPairing()}
              >
                {startingPairing ? (
                  <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Play className="size-3.5" aria-hidden="true" />
                )}
                {intl.formatMessage({ id: "settings.remoteControl.pairing.start" })}
              </Button>
            )
          ) : null}
          <Switch
            aria-label={intl.formatMessage({ id: "settings.remoteControl.enable.title" })}
            data-testid="remote-control-enabled-switch"
            checked={config?.enabled === true}
            disabled={configLoading || configSaving || !config}
            onCheckedChange={(checked) => void handleEnabledChange(checked)}
          />
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-4">
        <TabsList
          aria-label={intl.formatMessage({ id: "settings.remoteControl.tabs.label" })}
          className="inline-flex h-auto min-h-8 w-fit max-w-full flex-wrap items-center justify-start gap-0.5 rounded-xl border border-border bg-surface p-0.5"
          data-testid="remote-control-tabs"
        >
          <TabsTrigger
            value="devices"
            className={REMOTE_CONTROL_TAB_TRIGGER_CLASS}
            data-testid="remote-control-tab-devices"
          >
            {intl.formatMessage({ id: "settings.remoteControl.tabs.devices" })}
            {pendingCount > 0 ? (
              <span className="inline-flex min-w-4 items-center justify-center rounded-full bg-warning/20 px-1.5 text-ui-xs font-medium text-warning">
                {pendingCount}
              </span>
            ) : onlineDevices.length > 0 ? (
              <span className="inline-flex min-w-4 items-center justify-center rounded-full bg-success/20 px-1.5 text-ui-xs font-medium text-success">
                {onlineDevices.length}
              </span>
            ) : null}
          </TabsTrigger>
          <TabsTrigger
            value="service"
            className={REMOTE_CONTROL_TAB_TRIGGER_CLASS}
            data-testid="remote-control-tab-service"
          >
            {intl.formatMessage({ id: "settings.remoteControl.tabs.service" })}
          </TabsTrigger>
          <TabsTrigger
            value="security"
            className={REMOTE_CONTROL_TAB_TRIGGER_CLASS}
            data-testid="remote-control-tab-security"
          >
            {intl.formatMessage({ id: "settings.remoteControl.tabs.security" })}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="devices" forceMount className="min-w-0 data-[state=inactive]:hidden">
          <RemoteControlDevicesPanel
            enabled={config?.enabled === true}
            canStart={canStart}
            noMirrorTargetHint={intl.formatMessage({
              id: "settings.remoteControl.pairing.noMirrorTarget",
            })}
            pairing={pairing}
            pairingUrl={pairingUrl}
            startingPairing={startingPairing}
            stoppingPairing={stoppingPairing}
            devices={devices}
            devicesLoading={devicesLoading}
            deviceActionPendingId={deviceActionPendingId}
            canRenameDevice={canRenameDevice}
            canDisconnectDevice={canDisconnectDevice}
            onStartPairing={handleStartPairing}
            onStopPairing={handleStopPairing}
            onDecidePairing={handleDecidePairing}
            onRefreshDevices={refreshDevices}
            onRenameDevice={renameDevice}
            onDisconnectDevice={disconnectDevice}
            onRevokeDevice={revokeDevice}
          />
        </TabsContent>

        <TabsContent value="service" forceMount className="min-w-0 data-[state=inactive]:hidden">
          <RemoteControlConnectionSettings
            config={config}
            configSaving={configSaving}
            saveConfig={saveConfig}
            testConnection={testConnection}
            testingConnection={testingConnection}
            testSupported={bridge.testRemoteControlConnection !== undefined}
            updateGateway={updateGateway}
            updatingGatewayAction={updatingGatewayAction}
            gatewayUpdateSupported={canUpdateGateway}
          />
        </TabsContent>

        <TabsContent value="security" forceMount className="min-w-0 data-[state=inactive]:hidden">
          <RemoteControlSecuritySettings
            config={config}
            configLoading={configLoading}
            configSaving={configSaving}
            saveConfig={saveConfig}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
