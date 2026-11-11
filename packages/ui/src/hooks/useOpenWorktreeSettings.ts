import { useCallback } from "react";
import { useOptionalTabStore } from "@/store/TabStoreProvider.js";
import {
  useWorktreeSettingsNavigation,
  type WorktreeSettingsTarget,
} from "@/store/worktreeSidebarStore.js";
import { setPendingSettingsSection } from "@/lib/settingsNavigation.js";

export function useOpenWorktreeSettings() {
  const openSettingsTab = useOptionalTabStore((state) => state.openSettingsTab);
  return useCallback(
    (target: WorktreeSettingsTarget, section: "worktrees" | "environments" = "worktrees") => {
      // 同一工作树关闭确认框后再次点击，也要触发新的 UI 动作；不复用删除命令的幂等 requestId。
      useWorktreeSettingsNavigation
        .getState()
        .select(target.action ? { ...target, requestId: crypto.randomUUID() } : target);
      setPendingSettingsSection(section);
      openSettingsTab();
    },
    [openSettingsTab],
  );
}
