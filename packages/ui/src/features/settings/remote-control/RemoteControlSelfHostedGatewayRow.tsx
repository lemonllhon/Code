/* 自建远控网关部署指引、版本对比与一键更新操作栏（遵循 DESIGN.md text-ui-* 与语义色彩令牌）。 */
import { useCallback } from "react";
import { Copy, DownloadCloud, LoaderCircle, RefreshCw, Upload } from "lucide-react";
import { LCODE_UPDATE_SERVICE_ORIGIN } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type {
  RemoteControlGatewayUpdateAction,
  RemoteControlGatewayUpdateResult,
  RemoteControlTestResult,
} from "./remoteControlBridge.js";

const INSTALL_COMMAND = `curl -fsSL ${LCODE_UPDATE_SERVICE_ORIGIN}/api/v1/releases/remote-relay/install.sh | sh`;

interface RemoteControlSelfHostedGatewayRowProps {
  visible: boolean;
  hasAccessKey: boolean;
  testResult: RemoteControlTestResult | null;
  updateSupported: boolean;
  updatingAction: RemoteControlGatewayUpdateAction | null;
  onUpdateGateway?: (
    action: RemoteControlGatewayUpdateAction,
  ) => Promise<RemoteControlGatewayUpdateResult | null>;
  onRefreshHealth: () => Promise<void>;
}

export function RemoteControlSelfHostedGatewayRow({
  visible,
  hasAccessKey,
  testResult,
  updateSupported,
  updatingAction,
  onUpdateGateway,
  onRefreshHealth,
}: RemoteControlSelfHostedGatewayRowProps) {
  const { intl } = useLCodeIntl();

  const handleCopyInstallCommand = useCallback(async () => {
    try {
      await navigator.clipboard?.writeText(INSTALL_COMMAND);
      toast(intl.formatMessage({ id: "settings.remoteControl.selfHosted.installCopied" }));
    } catch (copyErr) {
      // 剪贴板权限受限时保留页内可全选的命令代码块。
      void copyErr;
    }
  }, [intl]);

  const handleTriggerUpdate = useCallback(
    async (action: RemoteControlGatewayUpdateAction) => {
      if (!onUpdateGateway) return;
      const result = await onUpdateGateway(action);
      if (!result) return;
      if (!result.success) {
        toast(
          intl.formatMessage(
            { id: "settings.remoteControl.selfHosted.updateFailed" },
            { error: result.error ?? "" },
          ),
        );
        return;
      }
      if (action === "restart") {
        toast(intl.formatMessage({ id: "settings.remoteControl.selfHosted.restartTriggered" }));
      } else if (result.update?.pendingRestartVersion) {
        toast(
          intl.formatMessage(
            { id: "settings.remoteControl.selfHosted.updatePendingIdle" },
            { version: result.update.pendingRestartVersion },
          ),
        );
      } else {
        toast(
          intl.formatMessage(
            { id: "settings.remoteControl.selfHosted.updateSuccess" },
            { version: result.webAssetsVersion ?? result.serverVersion ?? "" },
          ),
        );
      }
      await onRefreshHealth();
    },
    [intl, onRefreshHealth, onUpdateGateway],
  );

  if (!visible) return null;

  const pendingVersion = testResult?.update?.pendingRestartVersion ?? null;
  const serverVersion = testResult?.serverVersion;
  const webVersion = testResult?.webAssetsVersion ?? serverVersion;
  const desktopVersion = testResult?.desktopVersion;
  const canExecuteUpdate =
    updateSupported && Boolean(onUpdateGateway) && hasAccessKey && updatingAction === null;

  return (
    <SettingsRow
      label={intl.formatMessage({ id: "settings.remoteControl.selfHosted.title" })}
      description={intl.formatMessage({ id: "settings.remoteControl.selfHosted.description" })}
      control={
        <Button
          type="button"
          size="lg"
          variant="outline"
          data-testid="remote-control-copy-install-cmd"
          onClick={() => void handleCopyInstallCommand()}
        >
          <Copy className="size-4" aria-hidden="true" />
          {intl.formatMessage({ id: "settings.remoteControl.selfHosted.copyInstall" })}
        </Button>
      }
      detail={
        <div className="flex max-w-2xl flex-col gap-2.5">
          <code
            className="rounded-md border border-border bg-surface px-3 py-2 font-mono text-ui-xs text-foreground-subtle select-all break-all"
            data-testid="remote-control-install-cmd"
          >
            {INSTALL_COMMAND}
          </code>

          {testResult?.success && serverVersion && desktopVersion ? (
            <SettingsNotice
              tone={pendingVersion || testResult.outdated ? "warning" : "success"}
              surface="inset"
              role="status"
              data-testid="remote-control-gateway-version-notice"
            >
              {pendingVersion
                ? intl.formatMessage(
                    { id: "settings.remoteControl.selfHosted.pendingIdle" },
                    {
                      pendingVersion,
                      activeBridges: testResult.activeBridges ?? 0,
                    },
                  )
                : testResult.outdated
                  ? intl.formatMessage(
                      { id: "settings.remoteControl.selfHosted.versionOutdated" },
                      {
                        serverVersion,
                        webVersion: webVersion ?? serverVersion,
                        desktopVersion,
                      },
                    )
                  : intl.formatMessage(
                      { id: "settings.remoteControl.selfHosted.versionUpToDate" },
                      {
                        serverVersion,
                        webVersion: webVersion ?? serverVersion,
                        desktopVersion,
                      },
                    )}
            </SettingsNotice>
          ) : null}

          {updateSupported && hasAccessKey ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant={testResult?.outdated ? "default" : "outline"}
                disabled={!canExecuteUpdate}
                data-testid="remote-control-gateway-pull-update"
                onClick={() => void handleTriggerUpdate("pull")}
              >
                {updatingAction === "pull" ? (
                  <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <DownloadCloud className="size-3.5" aria-hidden="true" />
                )}
                {intl.formatMessage({ id: "settings.remoteControl.selfHosted.actionPull" })}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canExecuteUpdate}
                data-testid="remote-control-gateway-push-update"
                onClick={() => void handleTriggerUpdate("push")}
              >
                {updatingAction === "push" ? (
                  <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Upload className="size-3.5" aria-hidden="true" />
                )}
                {intl.formatMessage({ id: "settings.remoteControl.selfHosted.actionPush" })}
              </Button>
              {pendingVersion ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!canExecuteUpdate}
                  data-testid="remote-control-gateway-restart-now"
                  onClick={() => void handleTriggerUpdate("restart")}
                >
                  {updatingAction === "restart" ? (
                    <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="size-3.5" aria-hidden="true" />
                  )}
                  {intl.formatMessage({ id: "settings.remoteControl.selfHosted.actionRestart" })}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      }
    />
  );
}
