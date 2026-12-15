// 远程控制「安全策略」标签页：允许新设备配对、配对链接有效期、空闲自动断开与隐私说明。
import { ShieldCheck } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Switch } from "@/components/ui/switch.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  buildDurationOptions,
  commitRemoteControlConfig,
  formatDurationMs,
  IDLE_DISCONNECT_OPTIONS_MS,
  PAIRING_TTL_OPTIONS_MS,
} from "./remoteControlSettingsShared.js";
import { SettingsGroupCard, SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import type { RemoteControlConfig, RemoteControlConfigPatch } from "./remoteControlBridge.js";

interface RemoteControlSecuritySettingsProps {
  config: RemoteControlConfig | null;
  configLoading: boolean;
  configSaving: boolean;
  saveConfig: (patch: RemoteControlConfigPatch) => Promise<{ success: boolean; error?: string }>;
}

export function RemoteControlSecuritySettings({
  config,
  configLoading,
  configSaving,
  saveConfig,
}: RemoteControlSecuritySettingsProps) {
  const { intl } = useLCodeIntl();

  return (
    <SettingsGroupCard
      icon={<ShieldCheck />}
      title={intl.formatMessage({ id: "settings.remoteControl.security.section" })}
      footer={
        /* v1 不做端到端加密：Worker 以 TLS 终止并可看到帧内容（PROTOCOL.md §8），
           按方案要求在设置页如实标注。 */
        intl.formatMessage({ id: "settings.remoteControl.privacy.note" })
      }
    >
      <SettingsRow
        label={intl.formatMessage({ id: "settings.remoteControl.allowNewDevices.title" })}
        description={intl.formatMessage({
          id: "settings.remoteControl.allowNewDevices.description",
        })}
        control={
          <Switch
            aria-label={intl.formatMessage({
              id: "settings.remoteControl.allowNewDevices.title",
            })}
            data-testid="remote-control-allow-new-devices"
            checked={config?.allowNewDevices === true}
            disabled={configLoading || configSaving || !config}
            onCheckedChange={(checked) =>
              void commitRemoteControlConfig({
                intl,
                saveConfig,
                patch: { allowNewDevices: checked },
                action: "toggle_allow_new_devices",
                trigger: "switch",
                successMessageId: "settings.remoteControl.config.saved",
              })
            }
          />
        }
      />
      <SettingsRow
        label={intl.formatMessage({ id: "settings.remoteControl.pairingTtl.title" })}
        description={intl.formatMessage({ id: "settings.remoteControl.pairingTtl.description" })}
        control={
          <Select
            value={config ? String(config.pairingTtlMs) : undefined}
            disabled={configSaving || !config}
            onValueChange={(value) => {
              void commitRemoteControlConfig({
                intl,
                saveConfig,
                patch: { pairingTtlMs: Number(value) },
                action: "change_pairing_ttl",
                trigger: "select",
                successMessageId: "settings.remoteControl.config.saved",
              });
            }}
          >
            <SelectTrigger size="lg" className="w-full min-w-0 justify-between">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {buildDurationOptions(config?.pairingTtlMs, PAIRING_TTL_OPTIONS_MS).map((ms) => (
                <SelectItem key={ms} value={String(ms)}>
                  {formatDurationMs(ms, intl)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
      <SettingsRow
        label={intl.formatMessage({ id: "settings.remoteControl.idleDisconnect.title" })}
        description={intl.formatMessage({
          id: "settings.remoteControl.idleDisconnect.description",
        })}
        control={
          <Select
            value={config ? String(config.idleDisconnectMs) : undefined}
            disabled={configSaving || !config}
            onValueChange={(value) => {
              void commitRemoteControlConfig({
                intl,
                saveConfig,
                patch: { idleDisconnectMs: Number(value) },
                action: "change_idle_disconnect",
                trigger: "select",
                successMessageId: "settings.remoteControl.config.saved",
              });
            }}
          >
            <SelectTrigger size="lg" className="w-full min-w-0 justify-between">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {buildDurationOptions(config?.idleDisconnectMs, IDLE_DISCONNECT_OPTIONS_MS).map(
                (ms) => (
                  <SelectItem key={ms} value={String(ms)}>
                    {ms === 0
                      ? intl.formatMessage({ id: "settings.remoteControl.idleDisconnect.never" })
                      : formatDurationMs(ms, intl)}
                  </SelectItem>
                ),
              )}
            </SelectContent>
          </Select>
        }
      />
    </SettingsGroupCard>
  );
}
