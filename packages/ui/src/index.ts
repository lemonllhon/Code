export { App } from "@/features/app-shell/App.js";
export { AppErrorBoundary, ScopedErrorBoundary } from "@/shared/components/ErrorBoundary.js";
export { Button } from "@/components/ui/button.js";
export { DesktopWindowFrame } from "@/features/app-shell/window-chrome/DesktopWindowFrame.js";
export { Root } from "@/features/app-shell/Root.js";
export { UpdateStatusWindowRoot } from "@/features/app-shell/update-status/UpdateStatusWindowRoot.js";
export { ConfirmDialogHost } from "@/shared/components/ConfirmDialog.js";
export { Terminal } from "@/features/terminal/Terminal.js";
export { GitGraphPane } from "@/features/git/graph/GitGraphPane.js";
export { SSHDialog, RemoteConnectionDialog } from "@/features/remote-connection/SSHDialog.js";
export { useTheme } from "@/styles/useTheme.js";
export type { Theme } from "@/styles/useTheme.js";
export { StoreProvider, useLCodeStore } from "@/shared/store/StoreProvider.js";
export {
  registerBaseWorkspaceServices,
  registerRemoteWorkspaceSession,
  unregisterRemoteWorkspaceSession,
  useRemoteWorkspaceSessionStore,
} from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
export { createRemoteWorkspaceDisconnectedError } from "@/features/remote-connection/model/remoteWorkspaceServiceError.js";

// Hooks —— 统一的服务和平台操作访问层
export {
  ServiceProvider,
  useServices,
  useWorkspaceServices,
  PlatformProvider,
  usePlatform,
  useSettings,
  useCredentials,
} from "@/shared/hooks/index.js";
export { useGitRepository } from "@/features/git/hooks/useGitRepository.js";

export { LCodeIntlProvider, useLCodeIntl } from "@/shared/i18n/index.js";
export { ResourceManagerApp } from "@/features/resource-manager/ResourceManagerApp.js";
export {
  FileDisplayInline,
  createFileDisplayDom,
  resolveFileDisplayDescriptor,
} from "@/features/file-explorer/model/FileDisplay.js";
export { playTaskNotificationSound } from "@/features/conversation/model/taskNotificationSound.js";
export { startVoiceAudioLevelMonitor as prepareVoiceCapture } from "@/features/voice-input/composer/voiceAudioLevel.js";
export {
  applyUiFontSizePx,
  loadUiFontSizePx,
  subscribeToUiFontSizeStorageChanges,
} from "@/styles/uiFontSize.js";
export {
  RendererUserActionTelemetry,
  setUserActionTelemetry,
} from "@/shared/lib/userActionTelemetry.js";
export { setReactErrorArmsReporter } from "@/shared/lib/reactErrorArmsTelemetry.js";
export { recordArmsCustomEventForE2E } from "@/shared/lib/armsCustomEventObservability.js";
export { generateMobileDeviceFingerprint, setStreamClientId } from "@/shared/lib/streamClientId.js";
export { GlobalDatabaseStartupLoading } from "@/features/app-shell/bootstrap/GlobalDatabaseStartupLoading.js";

export {
  LocalTtftObserver,
  setLocalTtftObserver,
} from "@/features/conversation/telemetry/localTtftObserver.js";
