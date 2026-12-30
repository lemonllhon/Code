import type { DesktopAssistantNavigationEvent } from "@lcode/shared";
import { setPendingSettingsSectionIntent } from "@/features/settings/shell/model/settingsNavigation.js";
import { navigateToVoiceInputSettings } from "@/features/voice-input/model/voiceInputNavigation.js";

export interface DesktopAssistantNavigationHandlers {
  openSettingsTab: () => void;
  focusSession: (workspacePath?: string, sessionId?: string) => void;
}

/**
 * 统一处理来自 Rust 桌面助手的白名单导航请求。
 *
 * - `settings.voice` 复用 `navigateToVoiceInputSettings`，一次直达「设置 → 配置 → 语音输入」卡片；
 * - `session` / `approval` 仅切换/聚焦原会话视图，绝不修改主窗口未发送草稿。
 */
export function dispatchDesktopAssistantNavigation(
  event: DesktopAssistantNavigationEvent,
  handlers: DesktopAssistantNavigationHandlers,
): void {
  switch (event.destination) {
    case "session":
    case "approval":
      handlers.focusSession(event.workspacePath, event.sessionId);
      return;
    case "settings.voice":
      navigateToVoiceInputSettings(handlers.openSettingsTab);
      return;
    case "settings.assistant":
      setPendingSettingsSectionIntent("desktopAssistant");
      handlers.openSettingsTab();
      return;
    case "settings.computerUse":
      setPendingSettingsSectionIntent("computerUse");
      handlers.openSettingsTab();
      return;
    case "settings.providers":
      setPendingSettingsSectionIntent("modelProvider");
      handlers.openSettingsTab();
      return;
    case "settings.shortcuts":
      setPendingSettingsSectionIntent("shortcuts");
      handlers.openSettingsTab();
      return;
  }
}
