import { BROWSER_VIEW_RESTORE_BOOTSTRAP_URL } from "@lcode/shared";
import { safeWebviewCall } from "./embeddedBrowserHelpers.js";

interface GuestAttachmentOptions {
  subscribe: (listener: (id: number) => void) => () => void;
  getPreviousId: () => number | null;
  isRestoring: () => boolean;
  onAttached: (id: number) => void;
}

/** 只复核当前节点的身份，guest 的创建、去重和历史恢复仍由原有路径负责。 */
export function watchBrowserGuestAttachment(
  view: ElectronWebviewTag,
  { subscribe, getPreviousId, isRestoring, onAttached }: GuestAttachmentOptions,
): () => void {
  if (typeof view.getWebContentsId !== "function") return () => {};
  let pendingCheck: number | undefined;
  const cancelCheck = () => {
    if (pendingCheck !== undefined) window.clearTimeout(pendingCheck);
    pendingCheck = undefined;
  };
  const check = (notifiedId?: number) => {
    if (!view.isConnected) return;
    const id = safeWebviewCall(() => view.getWebContentsId(), 0);
    if (id > 0 && id !== getPreviousId()) {
      // Main 的通知广播给所有标签。只接受当前节点自己读到的 id。
      if (notifiedId !== undefined && id !== notifiedId) return;
      cancelCheck();
      if (isRestoring() && view.getAttribute("src") === BROWSER_VIEW_RESTORE_BOOTSTRAP_URL)
        view.removeAttribute("src");
      onAttached(id);
      return;
    }
    // Electron 41 的 createGuest 回执可能晚于所有挂接事件，写入 id 后没有新事件。
    // bootstrap 不会提交页面，等 dom-ready 会卡住历史恢复。只在恢复中等待原节点可读。
    if (!isRestoring() || pendingCheck !== undefined) return;
    // 主窗口最小化时绘制帧会暂停。让出当前任务给 Electron 的 IPC 回执，再核对实际 id。
    pendingCheck = window.setTimeout(() => {
      pendingCheck = undefined;
      if (isRestoring()) check();
    }, 0);
  };
  const handleAttach = () => check();
  const handleLoading = () => {
    if (isRestoring()) check();
  };
  const unsubscribe = subscribe(check);
  view.addEventListener("did-attach", handleAttach);
  view.addEventListener("did-start-loading", handleLoading);
  view.addEventListener("destroyed", cancelCheck);
  // React effect 重新订阅时，原来的挂接通知可能已经送达。
  handleLoading();
  return () => {
    cancelCheck();
    unsubscribe();
    view.removeEventListener("did-attach", handleAttach);
    view.removeEventListener("did-start-loading", handleLoading);
    view.removeEventListener("destroyed", cancelCheck);
  };
}
