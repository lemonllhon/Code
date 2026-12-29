import { Switch } from "@/components/ui/switch.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

/** 控制聊天输入框内语音输入入口是否显示与可用的全局总开关，默认关闭。 */
export function VoiceInputEnableRow() {
  const { intl } = useLCodeIntl();
  const { settings, loading, update } = useSettings();
  const enabled = settings?.voiceInputEnabled === true;
  const label = intl.formatMessage({ id: "voiceInput.card.enabledToggleLabel" });

  return (
    <div className="flex items-start justify-between gap-3 rounded-lg border border-border/80 bg-surface/40 px-3.5 py-2.5 sm:items-center">
      <div className="min-w-0 flex-1">
        <p className="text-ui-sm font-medium text-foreground">{label}</p>
        <p className="mt-0.5 text-ui-xs leading-5 text-foreground-subtle">
          {intl.formatMessage({ id: "voiceInput.card.enabledToggleDescription" })}
        </p>
      </div>
      <Switch
        checked={enabled}
        disabled={loading || !settings}
        aria-label={label}
        data-testid="voice-input-enabled-toggle"
        onCheckedChange={(checked) => {
          void update({ voiceInputEnabled: checked });
        }}
      />
    </div>
  );
}
