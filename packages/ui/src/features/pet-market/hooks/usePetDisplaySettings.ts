import { useContext, useState } from "react";
import { petDisplayModeSchema, type PetDisplayMode } from "@lcode/shared";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { RemoteBrowserNavigationScopeContext } from "@/features/browser-use/hooks/useRemoteBrowserNavigationPersistence.js";

/** 客户端显示偏好只读写本机 base owner；远控的呈现门禁不回写桌面偏好。 */
export function usePetDisplaySettings() {
  const settings = useSettings(useBaseWorkspaceServices());
  const remoteControl = Boolean(useContext(RemoteBrowserNavigationScopeContext));
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const mode: PetDisplayMode = settings.settings?.desktopPetDisplayMode ?? "all";
  const save = async (value: string) => {
    setSaving(true);
    setFailed(false);
    try {
      await settings.update({ desktopPetDisplayMode: petDisplayModeSchema.parse(value) });
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return {
    mode,
    ready: settings.settings !== null,
    busy: saving || settings.loading,
    failed: failed || Boolean(settings.error),
    remoteControl,
    save,
  };
}
