import { BrowserWindow, dialog, type UtilityProcess } from "electron";
import { HostMessageTypes, type CuaInputTestCommand } from "@lcode/shared";
import { inputTestPage, observeInputTest } from "./cuaInputTestPage.js";

let owner: string | undefined;

export function createInputTestWindow(
  child: UtilityProcess,
  parent: BrowserWindow,
  isCurrent: () => boolean,
) {
  let active: { id: string; controller: AbortController; win?: BrowserWindow } | undefined;
  function respond(requestId: string, ok: boolean, pasteAllowed = false) {
    try {
      child.postMessage({ type: HostMessageTypes.CuaDesktopResult, requestId, ok, pasteAllowed });
    } catch {
      close(false);
    }
  }
  function close(notify = true) {
    if (!active) return;
    const { id, controller, win } = active;
    active = undefined;
    if (owner === id) owner = undefined;
    controller.abort();
    if (win && !win.isDestroyed()) win.destroy();
    if (notify) respond(id, false);
  }
  async function open({ testId, locale, canPaste }: CuaInputTestCommand) {
    if (owner || !parent.isFocused()) return;
    const controller = new AbortController();
    active = { id: testId, controller };
    owner = testId;
    const zh = locale === "zh-CN";
    const confirmation = await dialog.showMessageBox(parent, {
      type: "question",
      title: "LCode · Computer Use",
      buttons: zh ? ["取消", "开始验证"] : ["Cancel", "Run test"],
      defaultId: 0,
      cancelId: 0,
      message: zh ? "在测试窗口验证真实键鼠输入？" : "Test real input in an isolated window?",
      detail: zh
        ? "将移动鼠标并单击，输入两行测试文字，按下并释放方向键。按 Esc 或切换窗口可停止。"
        : "The pointer will move and click. Two lines of test text will be typed and an arrow key held and released. Press Esc or switch windows to stop.",
      ...(canPaste
        ? {
            checkboxLabel: zh
              ? "同时测试富文本粘贴（临时使用剪贴板）"
              : "Also test HTML paste using the clipboard temporarily",
            checkboxChecked: false,
          }
        : {}),
      signal: controller.signal,
    });
    if (
      confirmation.response !== 1 ||
      controller.signal.aborted ||
      !isCurrent() ||
      parent.isDestroyed() ||
      !parent.isFocused()
    )
      return;
    const title = "LCode-" + testId;
    const win = new BrowserWindow({
      parent,
      title,
      width: 450,
      height: 245,
      show: false,
      resizable: false,
      autoHideMenuBar: true,
      webPreferences: {
        partition: "cua-input-" + testId,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        devTools: false,
      },
    });
    active.win = win;
    const abort = () => {
      if (active?.id === testId) close();
    };
    win.once("closed", abort);
    win.once("blur", abort);
    win.webContents.once("render-process-gone", abort);
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (e) => {
      e.preventDefault();
      abort();
    });
    win.webContents.on("before-input-event", (event, input) => {
      if (input.key === "Escape") {
        event.preventDefault();
        abort();
      }
    });
    win.setMenu(null);
    await win.loadURL(
      "data:text/html;charset=utf-8," + encodeURIComponent(inputTestPage(title, zh)),
    );
    await win.webContents.executeJavaScript(observeInputTest);
    if (controller.signal.aborted || !isCurrent() || !parent.isFocused()) return;
    // 窗口显示异步，等待系统 focus 事件，不能把 show() 返回当成已取得键鼠焦点。
    const focused = new Promise<void>((resolve) => {
      win.once("focus", resolve);
      controller.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    win.show();
    await focused;
    if (controller.signal.aborted || !isCurrent() || !win.isFocused()) return;
    // 新创建的窗口在系统聚焦时可能还没有首帧，过早读取无障碍树会误报没有编辑框。
    const ready = await win.webContents.executeJavaScript(
      "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(document.hasFocus()))))",
    );
    if (ready !== true || controller.signal.aborted || !isCurrent() || !win.isFocused()) return;
    return { pasteAllowed: canPaste && confirmation.checkboxChecked === true };
  }
  async function handle({
    requestId,
    command,
  }: {
    requestId: string;
    command: CuaInputTestCommand;
  }) {
    const { testId, step } = command;
    if (step === "close") {
      if (active?.id === testId) close(false);
      return;
    }
    let ok = false,
      paste = false;
    try {
      if (isCurrent() && !parent.isDestroyed()) {
        if (step === "open") {
          const result = await open(command);
          ok = !!result;
          paste = !!result?.pasteAllowed;
        } else {
          const win = active?.id === testId ? active.win : undefined;
          if (win && !win.isDestroyed() && win.isFocused()) {
            const verified = await win.webContents.executeJavaScript(
              "window.verify(" + JSON.stringify(step) + ")",
            );
            ok = verified === true && active?.id === testId && isCurrent() && win.isFocused();
          }
        }
      }
    } catch {
      ok = false;
    }
    if (!ok && active?.id === testId) close(false);
    respond(requestId, ok, paste);
  }
  return { handle, dispose: () => close(false) };
}
