import type { IPlatformDesktopAssistantService } from "@lcode/shared";

/** 桌面助手（LCode Dive）与全应用采音互斥租约的 Renderer 侧平台适配桥。 */
export function createDesktopAssistantPlatformBridge(): IPlatformDesktopAssistantService {
  return {
    getDesktopAssistantSnapshot: window.lcode.getDesktopAssistantSnapshot
      ? () => window.lcode.getDesktopAssistantSnapshot!()
      : undefined,
    checkDesktopAssistantComponent: window.lcode.checkDesktopAssistantComponent
      ? () => window.lcode.checkDesktopAssistantComponent!()
      : undefined,
    manageDesktopAssistantComponent: window.lcode.manageDesktopAssistantComponent
      ? (request) => window.lcode.manageDesktopAssistantComponent!(request)
      : undefined,
    recoverDesktopAssistantBounds: window.lcode.recoverDesktopAssistantBounds
      ? () => window.lcode.recoverDesktopAssistantBounds!()
      : undefined,
    openDesktopAssistant: window.lcode.openDesktopAssistant
      ? (request) => window.lcode.openDesktopAssistant!(request)
      : undefined,
    closeDesktopAssistant: window.lcode.closeDesktopAssistant
      ? () => window.lcode.closeDesktopAssistant!()
      : undefined,
    syncDesktopAssistantContext: window.lcode.syncDesktopAssistantContext
      ? (context) => window.lcode.syncDesktopAssistantContext!(context)
      : undefined,
    acquireLocalAudioCaptureLease: window.lcode.acquireLocalAudioCaptureLease
      ? (request) => window.lcode.acquireLocalAudioCaptureLease!(request)
      : undefined,
    releaseLocalAudioCaptureLease: window.lcode.releaseLocalAudioCaptureLease
      ? (request) => window.lcode.releaseLocalAudioCaptureLease!(request)
      : undefined,
    onDesktopAssistantState: window.lcode.onDesktopAssistantState
      ? (handler) => window.lcode.onDesktopAssistantState!(handler)
      : undefined,
    onDesktopAssistantNavigate: window.lcode.onDesktopAssistantNavigate
      ? (handler) => window.lcode.onDesktopAssistantNavigate!(handler)
      : undefined,
  };
}
