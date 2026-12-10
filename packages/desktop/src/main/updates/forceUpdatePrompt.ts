import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { DesktopForceUpdateDialogState, DesktopForceUpdatePhase, Locale } from "@lcode/shared";
import type { ForceAutoUpdateState } from "./autoUpdater.js";
import {
  attachDesktopDialogSession,
  resolveDesktopDialogPreloadPath,
  type DesktopDialogController,
} from "../windows/desktopDialogHost.js";
import type { ForceUpdateDialogText, ForceUpdateGuardLogger } from "./forceUpdateGuard.js";

const FORCE_UPDATE_PROMPT_WIDTH = 480;
const FORCE_UPDATE_PROMPT_HEIGHT = 256;

type ForceUpdatePromptAction = "auto" | "manual" | "quit";
type StartForceAutoUpdate = (
  onStateChange: (state: ForceAutoUpdateState) => void,
) => (() => void) | void;

interface ShowForceUpdatePromptOptions {
  startAutoUpdate?: StartForceAutoUpdate;
}

function readForceUpdatePromptIcon(): string | null {
  try {
    const iconPath = resolve(process.cwd(), "build/icon.png");
    const icon = readFileSync(iconPath).toString("base64");
    return `data:image/png;base64,${icon}`;
  } catch {
    return null;
  }
}

export async function showForceUpdatePrompt(
  text: ForceUpdateDialogText,
  locale: Locale,
  logger: ForceUpdateGuardLogger,
  options: ShowForceUpdatePromptOptions = {},
): Promise<ForceUpdatePromptAction> {
  const { BrowserWindow, nativeTheme } = await import("electron");
  const parentWindow =
    BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? undefined;

  const baseState: Omit<DesktopForceUpdateDialogState, "phase"> = {
    kind: "force-update",
    locale,
    title: text.title,
    message: text.message,
    detailLines: text.detail.split("\n"),
    autoButton: text.autoUpdateButton,
    manualButton: text.manualUpdateButton,
    quitButton: text.quitButton,
    iconDataUrl: readForceUpdatePromptIcon(),
  };

  return new Promise<ForceUpdatePromptAction>((resolvePrompt) => {
    let resolved = false;
    let shown = false;
    let autoUpdateDispose: (() => void) | undefined;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    let controller: DesktopDialogController | undefined;

    const win = new BrowserWindow({
      width: FORCE_UPDATE_PROMPT_WIDTH,
      height: FORCE_UPDATE_PROMPT_HEIGHT,
      minWidth: FORCE_UPDATE_PROMPT_WIDTH,
      minHeight: 220,
      parent: parentWindow,
      modal: Boolean(parentWindow),
      frame: false,
      transparent: false,
      hasShadow: true,
      roundedCorners: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      alwaysOnTop: !parentWindow,
      center: true,
      focusable: true,
      skipTaskbar: false,
      paintWhenInitiallyHidden: true,
      title: text.title,
      backgroundColor: nativeTheme.shouldUseDarkColors ? "#2b2b2b" : "#f8f8f8",
      webPreferences: {
        preload: resolveDesktopDialogPreloadPath(),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });

    const pushPhase = (phase: DesktopForceUpdatePhase) => {
      if (win.isDestroyed()) {
        return;
      }
      controller?.pushState({ ...baseState, phase });
    };

    const updatePromptHeight = (height: number) => {
      if (win.isDestroyed()) {
        return;
      }
      // 下载态隐藏版本说明后需要收回窗口高度，避免出现大片空白；确认关闭/错误态再恢复默认高度。
      win.setSize(FORCE_UPDATE_PROMPT_WIDTH, height);
      win.center();
    };

    const resolveOnce = (action: ForceUpdatePromptAction, closeWindow: boolean) => {
      if (resolved && !closeWindow) {
        return;
      }
      if (!resolved) {
        resolved = true;
        resolvePrompt(action);
      }
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
      }
      if (closeWindow && !win.isDestroyed()) {
        win.close();
      }
    };

    const startAutoUpdate = () => {
      if (autoUpdateDispose) {
        autoUpdateDispose();
      }
      logger.info("[force-update] 用户选择自动升级");
      pushPhase({ kind: "checking" });
      autoUpdateDispose = options.startAutoUpdate?.((state) => pushPhase(state)) ?? undefined;
    };

    const showPromptWindow = (source: string) => {
      if (win.isDestroyed()) {
        return;
      }
      if (!shown) {
        shown = true;
        logger.info(`[force-update] 显示强制升级提示窗口 source=${source}`);
      }
      win.show();
      win.focus();
      // 启动前没有主窗口时，原生消息框在部分开发环境不可见；显式置顶保证用户能看到强制升级提示。
      if (!parentWindow) {
        win.setAlwaysOnTop(true, "modal-panel");
      }
    };

    win.on("closed", () => {
      autoUpdateDispose?.();
      if (!resolved) {
        // 自动升级是异步流程，用户关闭保留中的强更窗口时仍要把最终退出动作交还给 guard。
        resolveOnce("quit", false);
      }
    });

    win.once("ready-to-show", () => showPromptWindow("ready-to-show"));
    win.webContents.once("did-finish-load", () => showPromptWindow("did-finish-load"));
    win.webContents.once("did-fail-load", (_event, errorCode, errorDescription) => {
      logger.warn("[force-update] 强制升级提示窗口加载失败", { errorCode, errorDescription });
      showPromptWindow("did-fail-load");
    });
    fallbackTimer = setTimeout(() => showPromptWindow("timeout"), 1000);

    void attachDesktopDialogSession({
      window: win,
      initialState: { ...baseState, phase: { kind: "idle" } },
      onSetHeight: updatePromptHeight,
      onAction: (action) => {
        if (action.type !== "force-update-action") {
          return;
        }
        if (action.action === "auto") {
          startAutoUpdate();
          return;
        }
        autoUpdateDispose?.();
        resolveOnce(action.action === "manual" ? "manual" : "quit", true);
      },
    }).then((attached) => {
      controller = attached;
    });
  });
}
