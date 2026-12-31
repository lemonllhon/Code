import { BrowserWindow, ipcMain } from "electron";
import {
  desktopAssistantComponentManageRequestSchema,
  desktopAssistantOpenRequestSchema,
  desktopAssistantWindowContextSchema,
  formatZodError,
  localAudioCaptureLeaseAcquireRequestSchema,
  localAudioCaptureLeaseReleaseRequestSchema,
  PlatformChannels,
  type DesktopAssistantComponentManageRequest,
  type DesktopAssistantComponentManageResult,
  type DesktopAssistantComponentStatus,
  type DesktopAssistantOpenRequest,
  type DesktopAssistantOpenResult,
  type DesktopAssistantRuntimeSnapshot,
  type DesktopAssistantWindowContext,
  type LocalAudioCaptureLeaseAcquireRequest,
  type LocalAudioCaptureLeaseAcquireResult,
  type LocalAudioCaptureLeaseReleaseRequest,
} from "@lcode/shared";

export interface DesktopAssistantIpcHandlers {
  getSnapshot(): DesktopAssistantRuntimeSnapshot;
  checkComponent(): Promise<DesktopAssistantComponentStatus>;
  manageComponent?(
    request: DesktopAssistantComponentManageRequest,
  ): Promise<DesktopAssistantComponentManageResult>;
  recoverVisibleBounds?(): DesktopAssistantRuntimeSnapshot;
  openForWindow(
    windowId: number,
    request: DesktopAssistantOpenRequest,
  ): Promise<DesktopAssistantOpenResult>;
  closeAssistant(): Promise<void>;
  syncWindowContext(windowId: number, context: DesktopAssistantWindowContext): void;
  acquireMainWindowAudioLease(
    windowId: number,
    request: LocalAudioCaptureLeaseAcquireRequest,
  ): LocalAudioCaptureLeaseAcquireResult;
  releaseMainWindowAudioLease(
    windowId: number,
    request: LocalAudioCaptureLeaseReleaseRequest,
  ): void;
}

/** 注册桌面助手（LCode Dive）与全应用采音互斥租约的 Main IPC 通道。 */
export function registerDesktopAssistantIpcHandlers(options: {
  logger: { warn: (...args: unknown[]) => void };
  assistant: DesktopAssistantIpcHandlers;
}): void {
  ipcMain.handle(PlatformChannels.DesktopAssistantSnapshotGet, () =>
    options.assistant.getSnapshot(),
  );

  ipcMain.handle(PlatformChannels.DesktopAssistantComponentCheck, () =>
    options.assistant.checkComponent(),
  );

  ipcMain.handle(
    PlatformChannels.DesktopAssistantComponentManage,
    async (_event, rawPayload: unknown): Promise<DesktopAssistantComponentManageResult> => {
      const parsed = desktopAssistantComponentManageRequestSchema.safeParse(rawPayload ?? {});
      if (!parsed.success) {
        options.logger.warn(
          `[desktop-assistant-component-manage] invalid payload: ${formatZodError(parsed.error)}`,
        );
        return {
          ok: false,
          status: "failed",
          reasonCode: "invalid_payload",
          errorMessage: "Invalid component management request",
        };
      }
      if (!options.assistant.manageComponent) {
        return {
          ok: false,
          status: "failed",
          reasonCode: "unsupported",
          errorMessage: "Component management is not available",
        };
      }
      return options.assistant.manageComponent(parsed.data);
    },
  );

  ipcMain.handle(PlatformChannels.DesktopAssistantBoundsRecover, () =>
    options.assistant.recoverVisibleBounds
      ? options.assistant.recoverVisibleBounds()
      : options.assistant.getSnapshot(),
  );

  ipcMain.handle(PlatformChannels.DesktopAssistantOpen, async (event, rawPayload: unknown) => {
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    if (!senderWindow) {
      return {
        ok: false,
        errorCode: "window_not_found",
        errorMessage: "Originating desktop window not found",
      } satisfies DesktopAssistantOpenResult;
    }
    const parsed = desktopAssistantOpenRequestSchema.safeParse(rawPayload ?? {});
    if (!parsed.success) {
      options.logger.warn(
        `[desktop-assistant-open] invalid payload: ${formatZodError(parsed.error)}`,
      );
      return {
        ok: false,
        errorCode: "launch_failed",
        errorMessage: "Invalid desktop assistant open payload",
      } satisfies DesktopAssistantOpenResult;
    }
    return options.assistant.openForWindow(senderWindow.id, parsed.data);
  });

  ipcMain.handle(PlatformChannels.DesktopAssistantClose, async () => {
    await options.assistant.closeAssistant();
  });

  ipcMain.handle(PlatformChannels.DesktopAssistantSyncContext, (event, rawPayload: unknown) => {
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    if (!senderWindow) return;
    const parsed = desktopAssistantWindowContextSchema.safeParse(rawPayload ?? {});
    if (!parsed.success) {
      options.logger.warn(
        `[desktop-assistant-sync-context] invalid payload: ${formatZodError(parsed.error)}`,
      );
      return;
    }
    options.assistant.syncWindowContext(senderWindow.id, parsed.data);
  });

  ipcMain.handle(
    PlatformChannels.LocalAudioCaptureLeaseAcquire,
    (event, rawPayload: unknown): LocalAudioCaptureLeaseAcquireResult => {
      const senderWindow = BrowserWindow.fromWebContents(event.sender);
      if (!senderWindow) {
        return { granted: false };
      }
      const parsed = localAudioCaptureLeaseAcquireRequestSchema.safeParse(rawPayload ?? {});
      if (!parsed.success) {
        options.logger.warn(
          `[local-audio-lease-acquire] invalid payload: ${formatZodError(parsed.error)}`,
        );
        return { granted: false };
      }
      return options.assistant.acquireMainWindowAudioLease(senderWindow.id, parsed.data);
    },
  );

  ipcMain.handle(PlatformChannels.LocalAudioCaptureLeaseRelease, (event, rawPayload: unknown) => {
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    if (!senderWindow) return;
    const parsed = localAudioCaptureLeaseReleaseRequestSchema.safeParse(rawPayload ?? {});
    if (!parsed.success) {
      options.logger.warn(
        `[local-audio-lease-release] invalid payload: ${formatZodError(parsed.error)}`,
      );
      return;
    }
    options.assistant.releaseMainWindowAudioLease(senderWindow.id, parsed.data);
  });
}
