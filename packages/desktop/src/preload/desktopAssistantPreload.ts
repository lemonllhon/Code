import type { IpcRenderer } from "electron";
import {
  PlatformChannels,
  type DesktopAssistantComponentManageRequest,
  type DesktopAssistantComponentManageResult,
  type DesktopAssistantComponentStatus,
  type DesktopAssistantNavigationEvent,
  type DesktopAssistantOpenRequest,
  type DesktopAssistantOpenResult,
  type DesktopAssistantRuntimeSnapshot,
  type DesktopAssistantWindowContext,
  type LocalAudioCaptureLeaseAcquireRequest,
  type LocalAudioCaptureLeaseAcquireResult,
  type LocalAudioCaptureLeaseReleaseRequest,
} from "@lcode/shared";

/** 桌面助手与全应用采音互斥租约 preload 能力面，保持 preload 入口精简。 */
export function createDesktopAssistantPreloadApi(ipcRenderer: IpcRenderer) {
  return {
    getDesktopAssistantSnapshot: (): Promise<DesktopAssistantRuntimeSnapshot> =>
      ipcRenderer.invoke(PlatformChannels.DesktopAssistantSnapshotGet),
    checkDesktopAssistantComponent: (): Promise<DesktopAssistantComponentStatus> =>
      ipcRenderer.invoke(PlatformChannels.DesktopAssistantComponentCheck),
    manageDesktopAssistantComponent: (
      request: DesktopAssistantComponentManageRequest,
    ): Promise<DesktopAssistantComponentManageResult> =>
      ipcRenderer.invoke(PlatformChannels.DesktopAssistantComponentManage, request),
    recoverDesktopAssistantBounds: (): Promise<DesktopAssistantRuntimeSnapshot> =>
      ipcRenderer.invoke(PlatformChannels.DesktopAssistantBoundsRecover),
    openDesktopAssistant: (
      request?: DesktopAssistantOpenRequest,
    ): Promise<DesktopAssistantOpenResult> =>
      ipcRenderer.invoke(PlatformChannels.DesktopAssistantOpen, request ?? {}),
    closeDesktopAssistant: (): Promise<void> =>
      ipcRenderer.invoke(PlatformChannels.DesktopAssistantClose),
    syncDesktopAssistantContext: (context: DesktopAssistantWindowContext): Promise<void> =>
      ipcRenderer.invoke(PlatformChannels.DesktopAssistantSyncContext, context),
    acquireLocalAudioCaptureLease: (
      request: LocalAudioCaptureLeaseAcquireRequest,
    ): Promise<LocalAudioCaptureLeaseAcquireResult> =>
      ipcRenderer.invoke(PlatformChannels.LocalAudioCaptureLeaseAcquire, request),
    releaseLocalAudioCaptureLease: (request: LocalAudioCaptureLeaseReleaseRequest): Promise<void> =>
      ipcRenderer.invoke(PlatformChannels.LocalAudioCaptureLeaseRelease, request),
    onDesktopAssistantState: (callback: (snapshot: DesktopAssistantRuntimeSnapshot) => void) => {
      const handler = (_event: unknown, snapshot: unknown) =>
        callback(snapshot as DesktopAssistantRuntimeSnapshot);
      ipcRenderer.on(PlatformChannels.DesktopAssistantState, handler);
      return () => ipcRenderer.removeListener(PlatformChannels.DesktopAssistantState, handler);
    },
    onDesktopAssistantNavigate: (callback: (event: DesktopAssistantNavigationEvent) => void) => {
      const handler = (_event: unknown, payload: unknown) =>
        callback(payload as DesktopAssistantNavigationEvent);
      ipcRenderer.on(PlatformChannels.DesktopAssistantNavigate, handler);
      return () => ipcRenderer.removeListener(PlatformChannels.DesktopAssistantNavigate, handler);
    },
  };
}
