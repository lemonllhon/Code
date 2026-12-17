// 远程控制「服务配置」标签页：本机显示名称、Worker 域名、接入 Key、测试连接。
// 草稿状态仅留在组件局部；保存一律经 useRemoteControl.saveConfig 以 Main 回读为准。
// 接入 Key 明文只停留在输入框里直到保存结束，成功/失败都立即清空（PROTOCOL.md §6.3）。
import { useCallback, useEffect, useRef, useState } from "react";
import { Link2, LoaderCircle } from "lucide-react";
import {
  DEFAULT_REMOTE_CONTROL_WORKER_BASE_URL,
  isDefaultRemoteControlWorkerBaseUrl,
  normalizeRemoteControlWorkerBaseUrl,
  REMOTE_CONTROL_DEVICE_NAME_MAX_LENGTH,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { toast } from "@/components/ui/toast.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { logger } from "@/shared/lib/logger.js";
import { startUserAction } from "@/shared/lib/userActionTelemetry.js";
import { commitRemoteControlConfig } from "./remoteControlSettingsShared.js";
import { SettingsGroupCard, SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import type {
  RemoteControlConfig,
  RemoteControlConfigPatch,
  RemoteControlGatewayUpdateAction,
  RemoteControlGatewayUpdateResult,
  RemoteControlTestResult,
} from "./remoteControlBridge.js";
import { RemoteControlSelfHostedGatewayRow } from "./RemoteControlSelfHostedGatewayRow.js";

interface RemoteControlConnectionSettingsProps {
  config: RemoteControlConfig | null;
  configSaving: boolean;
  saveConfig: (patch: RemoteControlConfigPatch) => Promise<{ success: boolean; error?: string }>;
  testConnection: () => Promise<RemoteControlTestResult | null>;
  testingConnection: boolean;
  /** 平台是否实现了契约外的可选「测试连接」能力;未实现时按钮禁用而不是点了没反应。 */
  testSupported: boolean;
  updateGateway?: (
    action: RemoteControlGatewayUpdateAction,
  ) => Promise<RemoteControlGatewayUpdateResult | null>;
  updatingGatewayAction?: RemoteControlGatewayUpdateAction | null;
  gatewayUpdateSupported?: boolean;
}

export function RemoteControlConnectionSettings({
  config,
  configSaving,
  saveConfig,
  testConnection,
  testingConnection,
  testSupported,
  updateGateway,
  updatingGatewayAction = null,
  gatewayUpdateSupported = false,
}: RemoteControlConnectionSettingsProps) {
  const { intl } = useLCodeIntl();
  const [desktopNameDraft, setDesktopNameDraft] = useState("");
  const desktopNameTouched = useRef(false);
  const [workerBaseUrlDraft, setWorkerBaseUrlDraft] = useState(
    DEFAULT_REMOTE_CONTROL_WORKER_BASE_URL,
  );
  const workerBaseUrlTouched = useRef(false);
  const [accessKeyDraft, setAccessKeyDraft] = useState("");
  const [testResult, setTestResult] = useState<RemoteControlTestResult | null>(null);

  // 配置以 Main 回读为准；用户尚未编辑时回填，不覆盖正在编辑的内容。
  useEffect(() => {
    if (config && !workerBaseUrlTouched.current) {
      setWorkerBaseUrlDraft(config.workerBaseUrl);
    }
    if (config && !desktopNameTouched.current) {
      setDesktopNameDraft(config.desktopName ?? "");
    }
  }, [config]);

  const trimmedDesktopNameDraft = desktopNameDraft.trim();
  const desktopNameDirty = trimmedDesktopNameDraft !== (config?.desktopName ?? "");

  // 空输入明确表示恢复官方托管地址，不把“空”持久化为第二种默认状态。
  const normalizedWorkerBaseUrlDraft = workerBaseUrlDraft.trim()
    ? normalizeRemoteControlWorkerBaseUrl(workerBaseUrlDraft)
    : DEFAULT_REMOTE_CONTROL_WORKER_BASE_URL;
  const workerBaseUrlDirty =
    normalizedWorkerBaseUrlDraft !==
    (config?.workerBaseUrl ?? DEFAULT_REMOTE_CONTROL_WORKER_BASE_URL);
  const managedService = isDefaultRemoteControlWorkerBaseUrl(
    normalizedWorkerBaseUrlDraft ?? workerBaseUrlDraft,
  );

  const handleSaveDesktopName = useCallback(async () => {
    const saved = await commitRemoteControlConfig({
      intl,
      saveConfig,
      patch: { desktopName: trimmedDesktopNameDraft },
      action: "save_desktop_name",
      trigger: "button",
      successMessageId: "settings.remoteControl.desktopName.saved",
    });
    if (saved) {
      desktopNameTouched.current = false;
      setDesktopNameDraft(trimmedDesktopNameDraft);
    }
  }, [intl, saveConfig, trimmedDesktopNameDraft]);

  const handleSaveWorkerBaseUrl = useCallback(async () => {
    // 与 Main/Worker 同口径（@lcode/shared）：仅接受 https，或 localhost 系的 http。
    const normalized = normalizedWorkerBaseUrlDraft;
    if (!normalized) {
      toast(intl.formatMessage({ id: "settings.remoteControl.workerBaseUrl.invalid" }));
      return;
    }
    const saved = await commitRemoteControlConfig({
      intl,
      saveConfig,
      patch: { workerBaseUrl: normalized },
      action: "save_worker_base_url",
      trigger: "button",
      successMessageId: "settings.remoteControl.config.saved",
    });
    if (saved) {
      workerBaseUrlTouched.current = false;
      setWorkerBaseUrlDraft(normalized);
    }
  }, [intl, normalizedWorkerBaseUrlDraft, saveConfig]);

  const handleSaveAccessKey = useCallback(async () => {
    const accessKey = accessKeyDraft.trim();
    if (!accessKey) return;
    const trace = startUserAction({
      featureId: "settings.remoteControl",
      action: "save_access_key",
      trigger: "button",
    });
    const result = await saveConfig({ accessKey });
    // 无论成败都立即清空输入：明文只允许在输入框里停留到保存动作结束。
    setAccessKeyDraft("");
    if (result.success) {
      trace.complete({ resultSource: "platform_result" });
      toast(intl.formatMessage({ id: "settings.remoteControl.accessKey.saved" }));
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
  }, [accessKeyDraft, intl, saveConfig]);

  const handleTestConnection = useCallback(async () => {
    const trace = startUserAction({
      featureId: "settings.remoteControl",
      action: "test_connection",
      trigger: "button",
    });
    const result = await testConnection();
    if (!result) {
      // 平台未提供测试连接能力（契约外可选通道），按钮已禁用，正常不会走到这里。
      trace.fail({ failureStage: "capability_missing" });
      return;
    }
    setTestResult(result);
    if (result.success) {
      trace.complete({ resultSource: "platform_result" });
      return;
    }
    trace.fail({ failureStage: "health_check_failed" });
    // 健康检查失败原因不含凭据，可以记日志辅助定位域名/部署问题。
    logger.warn("[remote-control] 测试连接失败", { error: result.error ?? null });
  }, [testConnection]);

  return (
    <SettingsGroupCard
      icon={<Link2 />}
      title={intl.formatMessage({ id: "settings.remoteControl.group.connection" })}
    >
      <SettingsRow
        label={intl.formatMessage({ id: "settings.remoteControl.desktopName.title" })}
        description={intl.formatMessage({ id: "settings.remoteControl.desktopName.description" })}
        control={
          <Button
            type="button"
            size="lg"
            disabled={configSaving || !desktopNameDirty}
            onClick={() => void handleSaveDesktopName()}
          >
            {intl.formatMessage({ id: "settings.remoteControl.config.save" })}
          </Button>
        }
        detail={
          <Input
            size="lg"
            maxLength={REMOTE_CONTROL_DEVICE_NAME_MAX_LENGTH}
            value={desktopNameDraft}
            placeholder={
              config?.defaultDesktopName
                ? intl.formatMessage(
                    { id: "settings.remoteControl.desktopName.placeholder" },
                    { host: config.defaultDesktopName },
                  )
                : intl.formatMessage({
                    id: "settings.remoteControl.desktopName.placeholderDefault",
                  })
            }
            data-testid="remote-control-desktop-name"
            onChange={(event) => {
              desktopNameTouched.current = true;
              setDesktopNameDraft(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && desktopNameDirty) {
                void handleSaveDesktopName();
              }
            }}
            className="max-w-lg"
          />
        }
      />
      <SettingsRow
        label={intl.formatMessage({ id: "settings.remoteControl.workerBaseUrl.title" })}
        description={intl.formatMessage({ id: "settings.remoteControl.workerBaseUrl.description" })}
        control={
          <Button
            type="button"
            size="lg"
            disabled={configSaving || !workerBaseUrlDirty}
            onClick={() => void handleSaveWorkerBaseUrl()}
          >
            {intl.formatMessage({ id: "settings.remoteControl.config.save" })}
          </Button>
        }
        detail={
          <Input
            size="lg"
            value={workerBaseUrlDraft}
            placeholder={DEFAULT_REMOTE_CONTROL_WORKER_BASE_URL}
            data-testid="remote-control-worker-base-url"
            onChange={(event) => {
              workerBaseUrlTouched.current = true;
              setWorkerBaseUrlDraft(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && workerBaseUrlDirty) {
                void handleSaveWorkerBaseUrl();
              }
            }}
            className="max-w-lg font-mono"
          />
        }
      />
      <SettingsRow
        label={intl.formatMessage({ id: "settings.remoteControl.accessKey.title" })}
        description={intl.formatMessage({ id: "settings.remoteControl.accessKey.description" })}
        control={
          <Button
            type="button"
            size="lg"
            disabled={configSaving || accessKeyDraft.trim() === ""}
            onClick={() => void handleSaveAccessKey()}
          >
            {intl.formatMessage({ id: "settings.remoteControl.accessKey.save" })}
          </Button>
        }
        detail={
          <div className="flex max-w-lg flex-col gap-1.5">
            <Input
              size="lg"
              type="password"
              autoComplete="off"
              value={accessKeyDraft}
              placeholder={intl.formatMessage({
                id: "settings.remoteControl.accessKey.placeholder",
              })}
              data-testid="remote-control-access-key"
              onChange={(event) => setAccessKeyDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && accessKeyDraft.trim() !== "") {
                  void handleSaveAccessKey();
                }
              }}
              className="font-mono"
            />
            <div
              className="text-ui-sm text-foreground-subtle"
              data-testid="remote-control-access-key-state"
            >
              {intl.formatMessage({
                id: config?.hasAccessKey
                  ? "settings.remoteControl.accessKey.configured"
                  : managedService
                    ? "settings.remoteControl.accessKey.managedService"
                    : "settings.remoteControl.accessKey.notConfigured",
              })}
            </div>
          </div>
        }
      />
      <SettingsRow
        label={intl.formatMessage({ id: "settings.remoteControl.testConnection.title" })}
        description={intl.formatMessage({
          id: "settings.remoteControl.testConnection.description",
        })}
        control={
          <Button
            type="button"
            size="lg"
            variant="outline"
            disabled={testingConnection || !testSupported || !config?.workerBaseUrl}
            data-testid="remote-control-test-connection"
            onClick={() => void handleTestConnection()}
          >
            {testingConnection ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            ) : null}
            {intl.formatMessage({ id: "settings.remoteControl.testConnection.action" })}
          </Button>
        }
        detail={
          testResult ? (
            <SettingsNotice
              tone={testResult.success ? "success" : "destructive"}
              surface="inset"
              role={testResult.success ? "status" : "alert"}
            >
              {testResult.success
                ? intl.formatMessage(
                    { id: "settings.remoteControl.testConnection.success" },
                    { latencyMs: testResult.latencyMs ?? 0 },
                  )
                : intl.formatMessage(
                    { id: "settings.remoteControl.testConnection.failed" },
                    { error: testResult.error ?? "" },
                  )}
            </SettingsNotice>
          ) : undefined
        }
      />
      <RemoteControlSelfHostedGatewayRow
        visible={!managedService || testResult?.selfHosted === true}
        hasAccessKey={config?.hasAccessKey === true}
        testResult={testResult}
        updateSupported={gatewayUpdateSupported}
        updatingAction={updatingGatewayAction}
        onUpdateGateway={updateGateway}
        onRefreshHealth={handleTestConnection}
      />
    </SettingsGroupCard>
  );
}
