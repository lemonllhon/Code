import { useState } from "react";
import {
  startupAnimationSettingsSchema,
  type StartupAnimationUpdate,
} from "@lcode/shared/startup-animation";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { usePlatform } from "@/shared/hooks/usePlatform.js";

const defaultSettings = startupAnimationSettingsSchema.parse({});
export function useStartupAnimationSettings() {
  const { settings, loading, updateStartupAnimation } = useSettings();
  const platform = usePlatform();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const value = settings?.desktopStartupAnimation ?? defaultSettings;
  const save = async (request: StartupAnimationUpdate) => {
    setSaving(true);
    setFailed(false);
    try {
      return await updateStartupAnimation(request);
    } catch {
      setFailed(true);
      return undefined;
    } finally {
      setSaving(false);
    }
  };
  return {
    value,
    availablePresets: platform.getStartupAnimationPresets?.() ?? [],
    busy: saving || loading,
    failed,
    save,
    preview: () => platform.previewStartupAnimation?.(value),
  };
}
