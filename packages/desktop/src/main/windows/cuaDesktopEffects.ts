import { BrowserWindow, clipboard, screen, type UtilityProcess } from "electron";
import { HostMessageTypes, type CuaDesktopCommand, type CuaInputTestCommand } from "@lcode/shared";
import { createInputTestWindow } from "./cuaInputTestWindow.js";
import { createClipboardLease } from "./cuaClipboard.js";
import { createPreviewController } from "./cuaPreviewController.js";

const lease = createClipboardLease(clipboard);

function createPreview(parent: BrowserWindow) {
  const { workArea } = screen.getDisplayMatching(parent.getBounds());
  const width = Math.min(360, Math.floor(workArea.width / 3));
  const height = Math.round((width * 9) / 16);
  const win = new BrowserWindow({
    width,
    height,
    x: workArea.x + workArea.width - width - 18,
    y: workArea.y + workArea.height - height - 18,
    show: false,
    frame: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    resizable: false,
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
    win.setIgnoreMouseEvents(true);
    win.setContentProtection(true);
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    // 静态文档不携带用户截图，避免进入 URL、日志和导航记录。像素只在临时窗口中显示。
    const page = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>body{margin:0;background:#171717}img{display:block;width:100vw;height:100vh;object-fit:contain}</style><img alt="">`;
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
        if (!parent.isDestroyed() && parent.isFocused() && !win.isDestroyed()) win.showInactive();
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
  const preview = createPreviewController(() => createPreview(win));
  const inputTest = createInputTestWindow(child, win, isCurrent);
  let disposed = false;
  function reset() {
    preview.hide();
    lease.release(child);
  }
  function close() {
    disposed = true;
    inputTest.dispose();
    win.off("blur", preview.hide);
    win.off("closed", close);
    child.off("exit", close);
    reset();
  }
  win.on("blur", preview.hide);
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
        if (!win.isFocused() || !validCapture(command.data)) return false;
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
