import { useCallback } from "react";
import { create } from "zustand";
import { setPendingSettingsSection } from "@/features/settings/shell/model/settingsNavigation.js";
import { useOptionalTabStore } from "@/features/app-shell/store/TabStoreProvider.js";

export const PROMPT_RULES_TARGET = "rules";

export const usePromptSettingsTarget = create<{
  target?: { project: string; promptId?: string; workingDirectory?: string };
}>()(() => ({}));

export function useOpenPromptSettings() {
  const open = useOptionalTabStore((state) => state.openSettingsTab);
  return useCallback(
    (project: string, promptId?: string, workingDirectory?: string) => {
      usePromptSettingsTarget.setState({ target: { project, promptId, workingDirectory } });
      setPendingSettingsSection("prompts");
      open();
    },
    [open],
  );
}
