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
} from "../desktop-assistant/settings.js";

/** 桌面助手（LCode Dive）与全应用采音互斥租约平台能力子面；仅 Desktop 实现，Web/手机为 undefined。 */
export interface IPlatformDesktopAssistantService {
  getDesktopAssistantSnapshot?(): Promise<DesktopAssistantRuntimeSnapshot>;
  checkDesktopAssistantComponent?(): Promise<DesktopAssistantComponentStatus>;
  manageDesktopAssistantComponent?(
    request: DesktopAssistantComponentManageRequest,
  ): Promise<DesktopAssistantComponentManageResult>;
  recoverDesktopAssistantBounds?(): Promise<DesktopAssistantRuntimeSnapshot>;
  openDesktopAssistant?(request?: DesktopAssistantOpenRequest): Promise<DesktopAssistantOpenResult>;
  closeDesktopAssistant?(): Promise<void>;
  syncDesktopAssistantContext?(context: DesktopAssistantWindowContext): Promise<void>;
  acquireLocalAudioCaptureLease?(
    request: LocalAudioCaptureLeaseAcquireRequest,
  ): Promise<LocalAudioCaptureLeaseAcquireResult>;
  releaseLocalAudioCaptureLease?(request: LocalAudioCaptureLeaseReleaseRequest): Promise<void>;
  onDesktopAssistantState?(
    handler: (snapshot: DesktopAssistantRuntimeSnapshot) => void,
  ): () => void;
  onDesktopAssistantNavigate?(
    handler: (event: DesktopAssistantNavigationEvent) => void,
  ): () => void;
}
