import { BrowserWindow, clipboard, screen, type Rectangle, type UtilityProcess } from "electron";
import { HostMessageTypes, type CuaDesktopCommand, type CuaInputTestCommand } from "@lcode/shared";
import { createInputTestWindow } from "./cuaInputTestWindow.js";
import { createClipboardLease } from "./cuaClipboard.js";
import {
  constrainPreviewBounds,
  createPreviewController,
  previewBounds,
} from "./cuaPreviewController.js";

const lease = createClipboardLease(clipboard);

function createPreview(
  parent: BrowserWindow,
  previous: Rectangle | undefined,
  remember: (bounds: Rectangle) => void,
  onExternalBlur: () => void,
) {
  const { workArea } = screen.getDisplayMatching(previous ?? parent.getBounds());
  const win = new BrowserWindow({
    ...previewBounds(workArea, previous),
    show: false,
    frame: false,
    // 去掉 Windows 隐形缩放边框，避免高 DPI 下移动后内容尺寸逐次缩小。
    thickFrame: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    // 修复原因：Windows 上 focusable: false（WS_EX_NOACTIVATE）的无边框窗口无法触发系统
    // HTCAPTION 拖拽循环，导致预览窗卡在右下角拖不动、遮挡底部队列；配合 showInactive() 仍可保证
    // 自动弹出时不抢焦点，仅在用户主动按住拖动时临时聚焦，松手后焦点交还主窗口。
    focusable: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    title: "LCode · Computer Use",
    backgroundColor: "#171717",
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: false,
      partition: "cua-preview",
    },
  });
  try {
    // 原先整窗穿透导致无法拖动，还会误点下方队列。保留非激活窗口，由系统拖动整张预览。
    const constrain = () => {
      if (win.isDestroyed()) return;
      const bounds = win.getBounds();
      const next = constrainPreviewBounds(screen.getDisplayMatching(bounds).workArea, bounds);
      if (
        next.x !== bounds.x ||
        next.y !== bounds.y ||
        next.width !== bounds.width ||
        next.height !== bounds.height
      ) {
        win.setBounds(next);
      }
    };
    win.on("move", () => {
      if (win.isDestroyed()) return;
      remember(win.getBounds());
      // Linux 不提供 moved，Windows 则等松手后再校正，避免跨屏时被拉回原屏。
      if (process.platform === "linux") constrain();
    });
    win.on("moved", () => {
      constrain();
      if (!win.isDestroyed()) remember(win.getBounds());
      // 拖动松手后把焦点交还主窗口，避免用户紧接着在输入框打字时失去焦点。
      if (!parent.isDestroyed() && win.isFocused()) parent.focus();
    });
    win.on("blur", () => {
      if (!parent.isDestroyed() && !parent.isFocused()) {
        onExternalBlur();
      }
    });
    screen.on("display-removed", constrain);
    screen.on("display-metrics-changed", constrain);
    win.once("closed", () => {
      screen.off("display-removed", constrain);
      screen.off("display-metrics-changed", constrain);
    });
    win.setContentProtection(true);
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    // 静态文档不携带用户截图，避免进入 URL、日志和导航记录。像素只在临时窗口中显示。
    const page = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
      <style>
        html, body { width:100%; height:100%; margin:0; background:#171717; user-select:none; -webkit-app-region:drag; app-region:drag; cursor:move }
        img { display:block; width:100vw; height:100vh; object-fit:contain; pointer-events:none }
      </style><img alt="" draggable="false">`;
    const ready = win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(page));
    return {
      async load(data: string) {
        await ready;
        if (win.isDestroyed()) return;
        await win.webContents.executeJavaScript(
          "document.images[0].src=" +
            JSON.stringify("data:image/png;base64," + data) +
            "; document.images[0].decode()",
        );
      },
      show() {
        if (
          !parent.isDestroyed() &&
          !win.isDestroyed() &&
          (parent.isFocused() || win.isFocused())
        ) {
          win.showInactive();
        }
      },
      isFocused() {
        return !win.isDestroyed() && win.isFocused();
      },
      destroy() {
        if (!win.isDestroyed()) win.destroy();
      },
    };
  } catch (error) {
    win.destroy();
    throw error;
  }
}

function validCapture(data: string) {
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(data)) return false;
  const header = Buffer.from(data.slice(0, 32), "base64");
  if (
    header.length < 24 ||
    header.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
    header.toString("ascii", 12, 16) !== "IHDR"
  )
    return false;
  const w = header.readUInt32BE(16),
    h = header.readUInt32BE(20);
  return w > 0 && h > 0 && w * h <= 36_000_000;
}

export function attachCuaDesktopEffects(
  child: UtilityProcess,
  win: BrowserWindow,
  isCurrent: () => boolean,
) {
  // 暂时失焦会销毁预览。仅在当前主窗口连接内记住位置，不保留画面。
  let previewPosition: Rectangle | undefined;
  const preview = createPreviewController(() =>
    createPreview(
      win,
      previewPosition,
      (bounds) => {
        previewPosition = bounds;
      },
      () => {
        preview.hide();
      },
    ),
  );
  const inputTest = createInputTestWindow(child, win, isCurrent);
  let disposed = false;
  function handleParentBlur() {
    // 拖动预览窗会短暂使主窗口失焦，此时焦点仍在预览窗自身，不应隐藏。
    if (preview.isFocused()) return;
    preview.hide();
  }
  function reset() {
    preview.hide();
    lease.release(child);
  }
  function close() {
    disposed = true;
    inputTest.dispose();
    win.off("blur", handleParentBlur);
    win.off("closed", close);
    child.off("exit", close);
    reset();
  }
  win.on("blur", handleParentBlur);
  win.once("closed", close);
  child.once("exit", close);
  function apply(command: CuaDesktopCommand) {
    if (disposed || win.isDestroyed() || !isCurrent()) {
      reset();
      return false;
    }
    switch (command.kind) {
      case "reset":
        reset();
        return true;
      case "hide":
        preview.hide();
        return true;
      case "preview":
        if ((!win.isFocused() && !preview.isFocused()) || !validCapture(command.data)) return false;
        void preview.show(command.data).catch(preview.hide);
        return true;
      case "prepare":
        return lease.acquire(child, command.leaseId, command);
      case "verify":
        return lease.verify(child, command.leaseId);
      case "release":
        lease.release(child, command.leaseId);
        return true;
    }
  }
  return ({
    requestId,
    command,
  }: {
    requestId: string;
    command: CuaDesktopCommand | CuaInputTestCommand;
  }) => {
    if (command.kind === "input-test") {
      if (!disposed) void inputTest.handle({ requestId, command });
      return;
    }
    let ok = false;
    try {
      ok = apply(command);
    } catch {
      reset();
    }
    if (command.kind === "prepare" || command.kind === "verify") {
      try {
        child.postMessage({ type: HostMessageTypes.CuaDesktopResult, requestId, ok });
      } catch {
        reset();
      }
    }
  };
}
