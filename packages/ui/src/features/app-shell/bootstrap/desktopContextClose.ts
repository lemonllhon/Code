import { DesktopCommandIds, type IPlatformService } from "@lcode/shared";
import { CLOSE_ACTIVE_CONTEXT_REQUEST_EVENT } from "@/shared/lib/closeActiveContext.js";
import { getCurrentWorkspaceTab, isSettingsTab, type TabStore } from "../store/tabStore.js";

function canReturnFromSettings(tabs: TabStore) {
  const state = tabs.getState();
  const active = state.tabs.find((tab) => tab.id === state.activeTabId);
  return Boolean(active && isSettingsTab(active) && getCurrentWorkspaceTab(state));
}

const overlaySelector =
  'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-slot="popover-content"]';

function hasActiveOverlay() {
  return Array.from(document.querySelectorAll(overlaySelector)).some(
    (overlay) =>
      !overlay.closest('[hidden], [inert], [aria-hidden="true"], [data-state="closed"]') &&
      overlay.getClientRects().length > 0,
  );
}

export function bindDesktopContextClose(
  platform: Pick<IPlatformService, "onCloseActiveContextRequest" | "executeDesktopCommand">,
  tabs: TabStore,
  isMacDesktop = false,
) {
  if (!platform.onCloseActiveContextRequest) return;
  const unsubscribe = platform.onCloseActiveContextRequest(() => {
    // 设置覆盖工作区时，隐藏的侧栏不会接收关闭请求。此前请求穿透到关窗，
    // 在 macOS 上触发退出全屏或隐藏。读当前窗口最新标签，优先复用返回按钮的动作。
    if (canReturnFromSettings(tabs)) {
      tabs.getState().returnFromSettings();
      return;
    }
    const event = new Event(CLOSE_ACTIVE_CONTEXT_REQUEST_EVENT, { cancelable: true });
    window.dispatchEvent(event);
    if (event.defaultPrevented) return;
    void platform.executeDesktopCommand(DesktopCommandIds.CloseWindow);
  });

  if (!isMacDesktop) return unsubscribe;
  // 在冒泡阶段让编辑、快捷键录制和弹层先处理 Esc。仅设置页确实能返回时才同步
  // 消费按键，避免未处理的 Esc 继续交给 macOS 原生全屏窗口。
  const onKeyDown = (event: KeyboardEvent) => {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      event.isComposing ||
      event.repeat ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      !canReturnFromSettings(tabs) ||
      (event.target instanceof HTMLElement &&
        (event.target.isContentEditable ||
          event.target.closest('input, textarea, select, [role="textbox"]'))) ||
      hasActiveOverlay()
    )
      return;
    event.preventDefault();
    tabs.getState().returnFromSettings();
  };
  window.addEventListener("keydown", onKeyDown);
  return () => {
    unsubscribe();
    window.removeEventListener("keydown", onKeyDown);
  };
}
