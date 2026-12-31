import { app, BrowserWindow, globalShortcut, screen } from "electron";
import { join, resolve } from "node:path";
import type { ISettingService } from "@lcode/services";
import {
  HostMessageTypes,
  LCODE_CUA_NATIVE_BINARY_PATH_ENV_KEY,
  LCODE_CUA_OVERLAY_SOCKET_ENV_KEY,
  LCODE_CUA_OVERLAY_TOKEN_ENV_KEY,
  PlatformChannels,
  resolveDesktopAssistantSettings,
} from "@lcode/shared";
import {
  configureQuickConversationShortcuts,
  setQuickConversationShortcutRecording,
} from "../windows/desktopQuickConversationWindows.js";
import { registerDesktopAssistantIpcHandlers } from "../ipc/desktopMainIpcDesktopAssistant.js";
import { createDesktopAssistantMainController } from "./desktopAssistantMainController.js";
import {
  createDesktopAssistantOverlayBridge,
  resolveBundledCuaNativeBinaryPath,
} from "./desktopAssistantOverlayBridge.js";
import { createDesktopAssistantShortcutOwner } from "./desktopAssistantShortcuts.js";

/** 装配主进程桌面助手控制器、窗口生命周期钩子与 IPC，保持 main/index.ts 精简。 */
export function createAppDesktopAssistantController(deps: {
  settingService: Pick<ISettingService, "get">;
  logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
  attachLocalWorkspaceSessionHost: (params: {
    windowId: number;
    clientMode: "desktop-continuous";
    source: "desktop-assistant";
  }) => {
    process: { postMessage(message: Record<string, unknown>): void };
    port: Electron.MessagePortMain;
    attachmentId: string;
  };
  getApplicationWindows: () => BrowserWindow[];
  mainDirname: string;
}) {
  const controller = createDesktopAssistantMainController({
    logger: deps.logger,
    readOverlayEnabled: async () => {
      const prefs = resolveDesktopAssistantSettings(
        (await deps.settingService.get()).desktopAssistant,
      );
      return prefs.enabled && prefs.overlayEnabled;
    },
    managedInstallDir: join(app.getPath("userData"), "components", "lcode-dive"),
    getDisplays: () => {
      const primaryId = screen.getPrimaryDisplay().id;
      return screen.getAllDisplays().map((d) => ({
        id: String(d.id),
        workArea: d.workArea,
        scaleFactor: d.scaleFactor,
        primary: d.id === primaryId,
      }));
    },
    probeOptions: {
      resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
      workspaceRoot: app.isPackaged ? undefined : resolve(deps.mainDirname, "../../../.."),
    },
    attachLocalDesktopHost: (windowId) => {
      const attached = deps.attachLocalWorkspaceSessionHost({
        windowId,
        clientMode: "desktop-continuous",
        source: "desktop-assistant",
      });
      return {
        ownerHostId: `window-host-${windowId}`,
        port: attached.port,
        detach: () => {
          try {
            attached.process.postMessage({
              type: HostMessageTypes.DetachServicePort,
              attachmentId: attached.attachmentId,
            });
          } catch (_hostClosed) {
            // 所属 Host 已退出时忽略 detach 发送错误，直接关闭主进程端端口。
            void _hostClosed;
          }
          attached.port.close();
        },
      };
    },
    focusAndNavigateWindow: (windowId, event) => {
      const win = BrowserWindow.fromId(windowId);
      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return false;
      if (win.isMinimized()) win.restore();
      win.show();
      win.moveTop();
      win.focus();
      win.webContents.send(PlatformChannels.DesktopAssistantNavigate, event);
      return true;
    },
    broadcastState: (channel, snapshot) => {
      for (const win of deps.getApplicationWindows()) {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send(channel, snapshot);
        }
      }
    },
    broadcastSettingsChanged: () => {
      for (const win of deps.getApplicationWindows()) {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send(PlatformChannels.SettingsChanged);
        }
      }
    },
  });

  const overlayBridge = createDesktopAssistantOverlayBridge({
    onOverlayEvent: (event, sessionId, workspaceKey, turnId) => {
      controller.emitOverlayEvent(event, sessionId, undefined, workspaceKey, turnId);
    },
    logger: deps.logger,
  });
  // 将令牌鉴权的本地视觉覆盖层管道与阶段 4 原生底座路径注入主进程环境，
  // 供 buildHostProcessEnv → Local Host → 受信任 node_repl 定向透传（不暴露给 Bash/第三方 MCP）。
  process.env[LCODE_CUA_OVERLAY_SOCKET_ENV_KEY] = overlayBridge.socketPath;
  process.env[LCODE_CUA_OVERLAY_TOKEN_ENV_KEY] = overlayBridge.token;
  const nativeCuaBinaryPath = resolveBundledCuaNativeBinaryPath({
    isPackaged: app.isPackaged,
    resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
    mainDirname: deps.mainDirname,
  });
  if (nativeCuaBinaryPath) {
    process.env[LCODE_CUA_NATIVE_BINARY_PATH_ENV_KEY] = nativeCuaBinaryPath;
  }

  const shortcuts = createDesktopAssistantShortcutOwner(globalShortcut, {
    onSummon: () => void controller.triggerGlobalAction("summon"),
    onVoiceInput: () => void controller.triggerGlobalAction("toggleDictation"),
    onTakeOver: () => void controller.triggerGlobalAction("takeover"),
  });

  app.on("browser-window-created", (_, win) => {
    win.on("minimize", () => controller.onOwnerWindowMinimized(win.id));
    win.on("closed", () => controller.onOwnerWindowClosed(win.id));
    win.webContents.on("render-process-gone", () =>
      controller.releaseAllAudioLeasesForWindow(win.id),
    );
    win.webContents.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument) {
        controller.releaseAllAudioLeasesForWindow(win.id);
      }
    });
  });

  app
    .whenReady()
    .then(() => {
      screen.on("display-removed", () => controller.onDisplaysChanged());
      screen.on("display-metrics-changed", () => controller.onDisplaysChanged());
      // 启动就绪后执行一次离线组件自检，确保已随包打入的 lcode-dive 在首次悬停或点击侧栏时即显示就绪态。
      void controller.checkComponent();
    })
    .catch(() => undefined);

  return {
    ...controller,
    configureShortcuts: (overrides: Record<string, string[]> | undefined, paused: boolean) => {
      configureQuickConversationShortcuts(overrides, paused);
      shortcuts.configure(overrides, paused);
      controller.setShortcutsStatus(shortcuts.status());
    },
    setShortcutRecording: (paused: boolean) => {
      setQuickConversationShortcutRecording(paused);
      shortcuts.setRecording(paused);
      controller.setShortcutsStatus(shortcuts.status());
    },
    shutdown: async () => {
      shortcuts.dispose();
      delete process.env[LCODE_CUA_OVERLAY_SOCKET_ENV_KEY];
      delete process.env[LCODE_CUA_OVERLAY_TOKEN_ENV_KEY];
      delete process.env[LCODE_CUA_NATIVE_BINARY_PATH_ENV_KEY];
      await overlayBridge.close();
      await controller.shutdown();
    },
    registerIpc: () =>
      registerDesktopAssistantIpcHandlers({ logger: deps.logger, assistant: controller }),
    bindCuaHostCallbacks: (
      winId: number,
      indicator: {
        handleState(
          source: Electron.UtilityProcess,
          event: import("@lcode/shared").HostCuaOperationStateResponse,
        ): void;
        clearSource(source: Electron.UtilityProcess): void;
      },
    ) => ({
      onCuaOperationStateChanged: (
        source: Electron.UtilityProcess,
        event: import("@lcode/shared").HostCuaOperationStateResponse,
      ) => {
        // 接管中的视觉撤销不代表又启动了一次操作，不能重置 Windows 指示条的活动期限。
        if (!event.active || !event.interrupted) indicator.handleState(source, event);
        controller.onCuaOperationStateChanged(event, winId);
      },
      onCuaOverlayEvent: (event: import("@lcode/shared").HostCuaOverlayEventResponse) => {
        controller.onCuaOverlayEvent(event, winId);
      },
      onCuaOperationStateSourceExited: (source: Electron.UtilityProcess) => {
        indicator.clearSource(source);
        controller.onOwnerHostExited(winId);
      },
    }),
  };
}
