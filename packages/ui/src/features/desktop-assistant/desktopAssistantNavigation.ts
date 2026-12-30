import type { DesktopAssistantNavigationEvent } from "@lcode/shared";
import { setPendingSettingsSectionIntent } from "@/features/settings/shell/model/settingsNavigation.js";
import { navigateToVoiceInputSettings } from "@/features/voice-input/model/voiceInputNavigation.js";

export interface DesktopAssistantNavigationHandlers {
  openSettingsTab: () => void;
  focusSession: (workspacePath?: string, sessionId?: string, interactionId?: string) => void;
}

/** 供原审批界面监听的同窗口事件，仅用于把待审批卡片滚动/聚焦到视野内，绝不修改草稿或自动批准。 */
export const DESKTOP_ASSISTANT_APPROVAL_FOCUS_EVENT = "lcode:desktop-assistant-focus-approval";

/**
 * 统一处理来自 Rust 桌面助手的白名单导航请求。
 *
 * - `settings.voice` 复用 `navigateToVoiceInputSettings`，一次直达「设置 → 配置 → 语音输入」卡片；
 * - `session` / `approval` 仅切换/聚焦原会话视图，绝不修改主窗口未发送草稿；
 * - `approval` 额外派发只读聚焦事件以高亮原审批卡片，绝不跳过审批。
 */
export function dispatchDesktopAssistantNavigation(
  event: DesktopAssistantNavigationEvent,
  handlers: DesktopAssistantNavigationHandlers,
): void {
  switch (event.destination) {
    case "session":
      handlers.focusSession(event.workspacePath, event.sessionId);
      return;
    case "approval":
      handlers.focusSession(event.workspacePath, event.sessionId, event.interactionId);
      if (typeof window !== "undefined" && typeof CustomEvent === "function") {
        window.dispatchEvent(
          new CustomEvent(DESKTOP_ASSISTANT_APPROVAL_FOCUS_EVENT, {
            detail: {
              workspacePath: event.workspacePath,
              sessionId: event.sessionId,
              interactionId: event.interactionId,
            },
          }),
        );
      }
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
