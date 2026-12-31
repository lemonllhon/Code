import type {
  DesktopAssistantComponentManageRequest,
  DesktopAssistantComponentManageResult,
  DesktopAssistantComponentStatus,
  DesktopAssistantNavigationEvent,
  DesktopAssistantOpenRequest,
  DesktopAssistantOpenResult,
  DesktopAssistantRuntimeSnapshot,
  DesktopAssistantWindowContext,
  LocalAudioCaptureLeaseAcquireRequest,
  LocalAudioCaptureLeaseAcquireResult,
  LocalAudioCaptureLeaseReleaseRequest,
} from "../../domains/desktop-assistant/settings.js";

/** 桌面助手与本机采音互斥租约专用 Electron IPC 通道（仅 Desktop Main 挂载）。 */
export const DesktopAssistantPlatformChannels = {
  DesktopAssistantSnapshotGet: "lcode:desktop-assistant-snapshot-get",
  DesktopAssistantComponentCheck: "lcode:desktop-assistant-component-check",
  DesktopAssistantComponentManage: "lcode:desktop-assistant-component-manage",
  DesktopAssistantBoundsRecover: "lcode:desktop-assistant-bounds-recover",
  DesktopAssistantOpen: "lcode:desktop-assistant-open",
  DesktopAssistantClose: "lcode:desktop-assistant-close",
  DesktopAssistantSyncContext: "lcode:desktop-assistant-sync-context",
  DesktopAssistantState: "lcode:desktop-assistant-state",
  DesktopAssistantNavigate: "lcode:desktop-assistant-navigate",
  LocalAudioCaptureLeaseAcquire: "lcode:local-audio-capture-lease-acquire",
  LocalAudioCaptureLeaseRelease: "lcode:local-audio-capture-lease-release",
} as const;

export interface DesktopAssistantPlatformChannelContracts {
  [DesktopAssistantPlatformChannels.DesktopAssistantSnapshotGet]: {
    request: void;
    response: DesktopAssistantRuntimeSnapshot;
  };
  [DesktopAssistantPlatformChannels.DesktopAssistantComponentCheck]: {
    request: void;
    response: DesktopAssistantComponentStatus;
  };
  [DesktopAssistantPlatformChannels.DesktopAssistantComponentManage]: {
    request: DesktopAssistantComponentManageRequest;
    response: DesktopAssistantComponentManageResult;
  };
  [DesktopAssistantPlatformChannels.DesktopAssistantBoundsRecover]: {
    request: void;
    response: DesktopAssistantRuntimeSnapshot;
  };
  [DesktopAssistantPlatformChannels.DesktopAssistantOpen]: {
    request: DesktopAssistantOpenRequest;
    response: DesktopAssistantOpenResult;
  };
  [DesktopAssistantPlatformChannels.DesktopAssistantClose]: {
    request: void;
    response: void;
  };
  [DesktopAssistantPlatformChannels.DesktopAssistantSyncContext]: {
    request: DesktopAssistantWindowContext;
    response: void;
  };
  [DesktopAssistantPlatformChannels.DesktopAssistantState]: {
    request: DesktopAssistantRuntimeSnapshot;
    response: void;
  };
  [DesktopAssistantPlatformChannels.DesktopAssistantNavigate]: {
    request: DesktopAssistantNavigationEvent;
    response: void;
  };
  [DesktopAssistantPlatformChannels.LocalAudioCaptureLeaseAcquire]: {
    request: LocalAudioCaptureLeaseAcquireRequest;
    response: LocalAudioCaptureLeaseAcquireResult;
  };
  [DesktopAssistantPlatformChannels.LocalAudioCaptureLeaseRelease]: {
    request: LocalAudioCaptureLeaseReleaseRequest;
    response: void;
  };
}
