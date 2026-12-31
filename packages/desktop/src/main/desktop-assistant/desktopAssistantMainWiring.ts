import { app, BrowserWindow, globalShortcut, screen } from "electron";
import { join, resolve } from "node:path";
import { HostMessageTypes, PlatformChannels } from "@lcode/shared";
import {
  configureQuickConversationShortcuts,
  setQuickConversationShortcutRecording,
} from "../windows/desktopQuickConversationWindows.js";
import { registerDesktopAssistantIpcHandlers } from "../ipc/desktopMainIpcDesktopAssistant.js";
import { createDesktopAssistantMainController } from "./desktopAssistantMainController.js";
import { createDesktopAssistantShortcutOwner } from "./desktopAssistantShortcuts.js";

/** 装配主进程桌面助手控制器、窗口生命周期钩子与 IPC，保持 main/index.ts 精简。 */
export function createAppDesktopAssistantController(deps: {
  logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
  attachLocalWorkspaceSessionHost: (params: {
    windowId: number;
    clientMode?: "web-remote-replayable" | "desktop-continuous";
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
      });
      app
        .whenReady()
        .then(() => {
          screen.on("display-removed", () => controller.onDisplaysChanged());
          screen.on("display-metrics-changed", () => controller.onDisplaysChanged());
        })
        .catch(() => undefined);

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
  });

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
        indicator.handleState(source, event);
        controller.onCuaOperationStateChanged(event);
      },
      onCuaOperationStateSourceExited: (source: Electron.UtilityProcess) => {
        indicator.clearSource(source);
        controller.onOwnerHostExited(winId);
      },
    }),
  };
}
