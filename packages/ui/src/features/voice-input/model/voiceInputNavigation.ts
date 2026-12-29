import { setPendingSettingsSectionIntent } from "@/features/settings/shell/model/settingsNavigation.js";
import { writePendingSettingsCardTarget } from "@/features/settings/shell/model/settingsCardIntent.js";

/** 跳转到「设置 → 配置 → 语音输入」卡片并触发一次性滚动与聚焦。 */
export function navigateToVoiceInputSettings(openSettingsTab?: () => void): void {
  // 先写卡片目标意图，再切到 configuration 分区；无论设置页是否已挂载都能精准定位。
  writePendingSettingsCardTarget("voiceInput");
  setPendingSettingsSectionIntent("configuration");
  openSettingsTab?.();
}

export function focusVoiceInputSettingsCard(element: HTMLElement | null): void {
  if (!element) return;
  if (typeof element.scrollIntoView === "function") {
    element.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  if (typeof element.focus === "function") {
    element.focus({ preventScroll: true });
  }
}
