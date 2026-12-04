/**
 * 桌面轻量弹窗窗口（关于、自定义端点输入、强制升级）的统一 Main 侧路由与加载器。
 *
 * 所有状态由 Main 按 webContents.id 单一持有并通过类型化 IPC 同步给独立 Vite renderer 页面，
 * 取代历史内联 data:text/html 字符串与 document.title / executeJavaScript 通信 hack。
 */
import type { BrowserWindow, IpcMain, IpcMainEvent, IpcMainInvokeEvent } from "electron";
import { join } from "node:path";
import {
  DESKTOP_DIALOG_ACTION_CHANNEL,
  DESKTOP_DIALOG_GET_STATE_CHANNEL,
  DESKTOP_DIALOG_SET_HEIGHT_CHANNEL,
  DESKTOP_DIALOG_STATE_CHANNEL,
  type DesktopDialogAction,
  type DesktopDialogState,
} from "@lcode/shared";

interface DesktopDialogSession {
  window: BrowserWindow;
  state: DesktopDialogState;
  onAction?: (action: DesktopDialogAction) => void;
  onSetHeight?: (height: number) => void;
}

const sessionsBySenderId = new Map<number, DesktopDialogSession>();
let ipcRegistered = false;

function ensureIpcRegistered(ipcMain: IpcMain): void {
  if (ipcRegistered) {
    return;
  }
  ipcRegistered = true;

  ipcMain.handle(DESKTOP_DIALOG_GET_STATE_CHANNEL, (event: IpcMainInvokeEvent) => {
    return sessionsBySenderId.get(event.sender.id)?.state ?? null;
  });

  ipcMain.on(DESKTOP_DIALOG_ACTION_CHANNEL, (event: IpcMainEvent, action: DesktopDialogAction) => {
    const session = sessionsBySenderId.get(event.sender.id);
    if (!session || !action || typeof action !== "object" || typeof action.type !== "string") {
      return;
    }
    if (action.type === "close") {
      if (!session.window.isDestroyed()) {
        session.window.close();
      }
      return;
    }
    session.onAction?.(action);
  });

  ipcMain.on(DESKTOP_DIALOG_SET_HEIGHT_CHANNEL, (event: IpcMainEvent, height: unknown) => {
    if (typeof height !== "number" || !Number.isFinite(height) || height <= 0) {
      return;
    }
    sessionsBySenderId.get(event.sender.id)?.onSetHeight?.(Math.round(height));
  });
}

export function resolveDesktopDialogPreloadPath(): string {
  return join(import.meta.dirname, "../preload/desktopDialog.cjs");
}

export interface DesktopDialogController {
  pushState(nextState: DesktopDialogState): void;
  dispose(): void;
}

export async function attachDesktopDialogSession(options: {
  window: BrowserWindow;
  initialState: DesktopDialogState;
  onAction?: (action: DesktopDialogAction) => void;
  onSetHeight?: (height: number) => void;
}): Promise<DesktopDialogController> {
  const { app, ipcMain } = await import("electron");
  ensureIpcRegistered(ipcMain);

  const senderId = options.window.webContents.id;
  const session: DesktopDialogSession = {
    window: options.window,
    state: options.initialState,
    onAction: options.onAction,
    onSetHeight: options.onSetHeight,
  };
  sessionsBySenderId.set(senderId, session);

  const dispose = () => {
    if (sessionsBySenderId.get(senderId) === session) {
      sessionsBySenderId.delete(senderId);
    }
  };
  options.window.once("closed", dispose);

  // 与主窗口和资源管理器一致：开发态走 Vite dev server，打包态加载签名包内静态产物。
  const devUrl = !app.isPackaged ? process.env["ELECTRON_RENDERER_URL"] : undefined;
  const loadPromise = devUrl
    ? options.window.loadURL(
        `${devUrl}/desktop-dialog.html?kind=${encodeURIComponent(options.initialState.kind)}`,
      )
    : options.window.loadFile(join(import.meta.dirname, "../renderer/desktop-dialog.html"), {
        query: { kind: options.initialState.kind },
      });
  void loadPromise;

  return {
    pushState(nextState: DesktopDialogState) {
      session.state = nextState;
      if (!options.window.isDestroyed()) {
        options.window.webContents.send(DESKTOP_DIALOG_STATE_CHANNEL, nextState);
      }
    },
    dispose,
  };
}
