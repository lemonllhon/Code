import { useState } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  STARTUP_ANIMATION_CHOICES,
  getStartupAnimationChoice,
  getStartupScene,
  startupAnimationChoicePatch,
  type StartupAnimationChoice,
} from "@lcode/shared/startup-animation";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useStartupAnimationSettings } from "@/features/settings/appearance/hooks/useStartupAnimationSettings.js";
import { AppearanceGroup } from "./AppearanceGroup.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import { StartupSceneEditor } from "./StartupSceneEditor.js";

export function StartupAnimationSettingsSection() {
  const { intl } = useLCodeIntl();
  const { value, availablePresets, busy, failed, save, preview } = useStartupAnimationSettings();
  const text = (key: string) => intl.formatMessage({ id: `settings.startupAnimation.${key}` });
  const [editing, setEditing] = useState(false);
  const isEnabled = value.mode !== "off";
  // 仅原版带音轨的电影视频存在音量；关闭、原始 Logo 与静音自定义场景隐藏无关控件。
  const hasVideoAudio = value.mode === "cinematic" && !getStartupScene(value);
  return (
    <AppearanceGroup
      icon={<Sparkles />}
      title={text("title")}
      description={text("description")}
      testId="startup-animation-settings"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2">
          <span className="text-ui-sm text-foreground-subtle">{text("selection")}</span>
          <Select
            value={getStartupAnimationChoice(value)}
            disabled={busy}
            onValueChange={(choice: StartupAnimationChoice) =>
              void save({ type: "preferences", ...startupAnimationChoicePatch(choice) })
            }
          >
            <SelectTrigger size="lg" aria-label={text("selection")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STARTUP_ANIMATION_CHOICES.map((choice) => (
                <SelectItem
                  key={choice}
                  value={choice}
                  disabled={
                    choice !== "official" && choice !== "off" && !availablePresets.includes(choice)
                  }
                >
                  {text(choice)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {hasVideoAudio ? (
          <div className="flex items-center gap-2">
            <span className="text-ui-sm text-foreground-subtle">{text("volume")}</span>
            <Select
              value={String(value.volume)}
              disabled={busy}
              onValueChange={(volume) => void save({ type: "preferences", volume: Number(volume) })}
            >
              <SelectTrigger size="lg" aria-label={text("volume")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[0, 0.25, 0.5, 0.75, 1].map((volume) => (
                  <SelectItem key={volume} value={String(volume)}>
                    {volume === 0 ? text("muted") : `${volume * 100}%`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
        {isEnabled ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={preview}>
            {text("preview")}
          </Button>
        ) : null}
        {value.mode === "cinematic" ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setEditing(!editing)}
            aria-expanded={editing}
          >
            {intl.formatMessage({ id: "settings.startupScene.title" })}
          </Button>
        ) : null}
      </div>
      {value.mode === "cinematic" && editing ? (
        <StartupSceneEditor key={value.preset} value={value} save={save} />
      ) : null}
      {failed ? (
        <SettingsNotice tone="destructive" surface="inset" role="alert">
          {text("saveFailed")}
        </SettingsNotice>
      ) : null}
    </AppearanceGroup>
  );
}
