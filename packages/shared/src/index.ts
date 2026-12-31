export * from "./domains/workspace-git/projectNative.js";
export * from "./domains/session/session-import.js";
export * from "./domains/session/session-mailbox.js";
export * from "./domains/session/teamChatRequests.js";
export * from "./domains/session/composer-predictions.js";
export * from "./domains/ui-platform/wallpaperMarket.js";
export * from "./domains/ui-platform/petMarket.js";
export type {
  FileBinaryPreview,
  FileEntry,
  FileMediaPreview,
  FileStat,
  FileTextSlice,
  FileWatchEvent,
  WorkspaceFileEntry,
  SystemInfo,
  AppSettings,
  ElectronReleaseChannel,
  IntegratedTerminalShellDialect,
  IntegratedTerminalShellOption,
  IntegratedTerminalShellSelection,
  Locale,
  LocalePreference,
  LCodeInteractionBehavior,
  TabId,
  TabState,
  ResourceUsageCategory,
  ResourceUsageBaseGroupKey,
  ResourceUsageProcess,
  HostResourceUsageProcess,
  ResourceUsageSnapshot,
  RemoteTargetSnapshot,
  RemoteWorkspaceSessionEntry,
  PersistedWorkspaceSessionEntry,
} from "./protocol/ipc/protocol.js";
export type { WorkspacePurpose } from "./domains/workspace-git/workspacePurpose.js";
export * from "./domains/workspace-git/localProjects.js";
export * from "./domains/workspace-git/projectDefinitions.js";
export * from "./domains/workspace-git/projectMemberSources.js";
export * from "./domains/runtime-environment/remoteDeviceDefinitions.js";
export * from "./domains/workspace-git/projectContext.js";
export * from "./domains/workspace-git/projectExecutionSet.js";
export * from "./domains/workspace-git/projectExecutionSetView.js";
export * from "./domains/settings/tokenUsageStatusBarSettings.js";
export * from "./domains/workspace-git/worktreePolicy.js";
export * from "./domains/session/sessionDefaults.js";
export * from "./domains/workspace-git/worktreeManagement.js";
export * from "./domains/workspace-git/worktreeExecution.js";
export * from "./domains/workspace-git/worktreeRecovery.js";
export * from "./domains/workspace-git/worktreeIntegration.js";
export * from "./domains/session/taskTitle.js";
export * from "./domains/runtime-environment/runtimeEnvironment.js";
export { DEFAULT_LOCALE } from "./protocol/ipc/protocol.js";
export { LCODE_VERSION, LCODE_COMMIT, LCODE_BUILD_TIME } from "./domains/settings/version.js";
export type { HelloMessage, HelloAckMessage } from "./protocol/ipc/handshake.js";
export type { ArmsRumEnv, LCodeEnv, LCodeProductFlavor } from "./domains/settings/env.js";
export type { RemoteAssetInstallMode } from "./domains/runtime-environment/remoteAssetInstallMode.js";
export type {
  RemoteResourcePackageId,
  RemoteResourcePackageSelection,
} from "./domains/runtime-environment/remoteResourcePackages.js";
export type {
  DockerConnectOptions,
  RemoteTarget,
  SSHConnectOptions,
  WSLConnectOptions,
} from "./domains/runtime-environment/remoteTarget.js";
export { stripRemoteTargetSecrets } from "./domains/runtime-environment/remoteTarget.js";
export { buildSshRemoteHostKey } from "./domains/runtime-environment/remoteSshHostKey.js";
export { buildRemoteEnvironmentKey } from "./domains/runtime-environment/remoteEnvironmentKey.js";
export type {
  ShortcutChannel,
  ShortcutCommandEntry,
  ShortcutCommandId,
  ParsedShortcutBinding,
} from "./domains/ui-platform/shortcutCommands.js";
export {
  SHORTCUT_COMMANDS,
  getDefaultShortcutBindings,
  isValidShortcutBinding,
  normalizeShortcutKey,
  parseShortcutBinding,
  serializeShortcutBinding,
} from "./domains/ui-platform/shortcutCommands.js";
export {
  LCODE_ENV,
  LCODE_PRODUCT_FLAVOR,
  LCODE_APP_VERSION_ENV,
  LCODE_BUILD_COMMIT_ID_ENV,
  RUNTIME_LCODE_DEBUG,
  LCODE_TELEMETRY_REPORT_ENDPOINT,
  LCODE_ARMS_RUM_ENDPOINT,
  LCODE_TELEMETRY_ENABLED,
  mapLCodeEnvToArmsRumEnv,
  normalizeLCodeEnv,
  normalizeLCodeProductFlavor,
} from "./domains/settings/env.js";
export * from "./protocol/ipc/errors.js";
export type { SessionCreateSource } from "./domains/session/sessionCreateSource.js";
export * from "./domains/telemetry/rendererActionTrace.js";
export * from "./protocol/ipc/validation.js";
export * from "./protocol/ipc/api.js";
export * from "./lcode-protocol/index.js";
export * from "./domains/providers/account-provider-state.js";
// re-home：旧协议承重面的幸存文件（消费者继续走 barrel，零感知）
export * from "./protocol/ipc/lcode-protocol-legacy-types.js";
export * from "./domains/session/lcode-task-types-core.js";
export * from "./domains/session/task-realtime-core.js";
export * from "./domains/runtime-environment/remote-workspace-identity.js";
export * from "./domains/providers/lcode-api-retry-status.js";
export * from "./domains/telemetry/lcode-network-debug-status.js";
export * from "./domains/session/lcode-session-visible-content.js";
export * from "./domains/extensions/official-mcp-auth.js";
export * from "./domains/extensions/official-mcp-tool-error.js";
export * from "./domains/session/conversation-message-projection-policy.js";
export * from "./domains/session/conversation-share.js";
export * from "./domains/session/conversation-preview-artifacts.js";
export * from "./domains/session/lcode-session-task-status.js";
export * from "./domains/session/lcode-tool-projection-memory.js";
export * from "./domains/extensions/lcode-slash-command-help.js";
export * from "./domains/runtime-environment/lcodeEndpoint.js";
export * from "./domains/providers/official-coding-plan-gateway.js";
export * from "./protocol/ipc/lcode-source-headers.js";
export * from "./domains/session/lcode-agent-policy.js";
export * from "./domains/session/lcode-media-policy.js";
export * from "./domains/ui-platform/media-preview.js";
export * from "./domains/extensions/plugin-display-name.js";
export * from "./domains/session/lcode-agent-runtime.js";
export * from "./domains/runtime-environment/runtimeEnv.js";
export * from "./domains/session/dynamic-workflow-feature.js";
export * from "./domains/session/markdown-artifact-images.js";
export * from "./protocol/ipc/serviceAuthority.js";
export * from "./domains/runtime-environment/server-remote.js";
export interface ICredentialStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}
export * from "./domains/ui-platform/workspaceExecutable.js";
export * from "./domains/ui-platform/test-ids.js";
export * from "./domains/ui-platform/test-ids-workflow.js";
export * from "./protocol/ipc/channels.js";
export * from "./domains/settings/storage.js";
export type { ResourceManagerBridge } from "./domains/telemetry/resourceManager.js";
export * from "./domains/providers/oauth.js";
export * from "./domains/ui-platform/desktopMenu.js";
export * from "./domains/ui-platform/feedback.js";
export * from "./domains/ui-platform/e2e-test-bridge.js";
export * from "./domains/runtime-environment/remoteAppConfig.js";
export * from "./domains/runtime-environment/remoteControl.js";
export * from "./domains/desktop-assistant/index.js";
export * from "./domains/ui-platform/windowWorkspace.js";
export * from "./domains/runtime-environment/remoteControlBridgeFrame.js";
export * from "./domains/settings/helpAppConfig.js";
export * from "./domains/runtime-environment/remoteAssetInstallMode.js";
export * from "./domains/settings/onboardingRecord.js";
export * from "./domains/runtime-environment/remoteResourcePackages.js";
export {
  BROWSER_SCREENSHOT_SURFACE_PREPARE_TIMEOUT_MS,
  BROWSER_VIEW_RESTORE_BOOTSTRAP_URL,
  LOCAL_MEDIA_PREVIEW_SCHEME,
  DesktopCommandIds,
  buildLocalMediaPreviewUrl,
  createOpenInEditorRemoteTarget,
  isSystemBrowserUrl,
} from "./domains/ui-platform/platform.js";
// Main 浏览器表面与窗口握手使用同一平台契约，公开类型不能只在实现文件内可见。
export type {
  BrowserViewSurfaceScaleMode,
  DesktopZoomState,
  WindowControlsOverlayMetrics,
  WindowControlsOverlayReadyPayload,
} from "./domains/ui-platform/platform.js";
export type {
  ArmsCustomEventPayload,
  ConfigureFinalArmsCustomEventE2ERequest,
  FinalArmsCustomEventE2EEntry,
  FinalArmsCustomEventPayload,
  RendererTelemetryEventPayload,
  TelemetryEventPayload,
  TelemetryRendererContext,
} from "./domains/telemetry/telemetry.js";
export {
  collectTelemetryRendererContext,
  resolveSafeTelemetryHostname,
  sanitizeTelemetryErrorMessage,
  sanitizeTelemetryEventDetail,
} from "./domains/telemetry/telemetry.js";
export type {
  RedactTelemetryTextOptions,
  TelemetryProviderIdentity,
  TelemetryProviderScope,
} from "./domains/telemetry/telemetryRedaction.js";
export {
  TELEMETRY_SAFE_BUILTIN_MODEL_IDS,
  TELEMETRY_TEXT_MAX_LENGTH,
  redactTelemetryText,
  redactTelemetryUrl,
  resolveTelemetryModelId,
  resolveTelemetryProviderScope,
  sanitizeTelemetryModelValue,
} from "./domains/telemetry/telemetryRedaction.js";
export * from "./domains/runtime-environment/remoteUsageTelemetry.js";
export * from "./domains/session/sessionCreateTelemetry.js";
export type { LaunchMarks } from "./domains/telemetry/launchMarks.js";
export {
  LAUNCH_MARKS_QUERY_KEY,
  parseLaunchMarks,
  serializeLaunchMarks,
} from "./domains/telemetry/launchMarks.js";
export type {
  CancelPendingRemoteConnectionRequest,
  BindRemoteWorkspaceSessionContextRequest,
  BrowserTabResidencyState,
  BrowserViewCloseTabNotification,
  BrowserViewCloseTabRequest,
  BrowserViewOperationPayload,
  BrowserViewResidencyReportPayload,
  BrowserViewResidencyTransitionPayload,
  BrowserViewRestoredTabShell,
  BrowserViewRestoreTabsRequest,
  BrowserViewScreenshotSurfacePreparePayload,
  BrowserViewScreenshotSurfaceReadyPayload,
  BrowserViewScreenshotSurfaceReleasePayload,
  BrowserViewViewportChangedPayload,
  ChromeBrowserDataImportError,
  ChromeBrowserDataImportOptions,
  ChromeBrowserDataImportResult,
  ConnectRemoteRequest,
  CreateTempTextAttachmentRequest,
  CreateTempTextAttachmentResult,
  SaveFileRequest,
  SaveFileResult,
  PrintPageToPdfResult,
  DesktopCommandId,
  CuaOsSupport,
  DesktopWindowChromeState,
  DesktopTitleBarTheme,
  DockerContainerInfo,
  EditorInfo,
  ApplicationIconInfo,
  ApplicationIconLocator,
  ApplicationIconRequest,
  BrowserGuestAttachRejectReason,
  BrowserGuestAttachResult,
  EmbeddedBrowserDataClearResult,
  EmbeddedBrowserOpenUrlRequest,
  IPlatformService,
  OpenInEditorRemoteTarget,
  OpenInEditorOptions,
  PostUpdateReleaseNotesPayload,
  RemoteConnectionRuntimeLog,
  RemoteSessionClosedEvent,
  RemoteServiceSession,
  SSHConfigAliasOption,
  TaskNotificationPayload,
  UpdateCheckResultPayload,
  UpdateStatePayload,
  WSLDistro,
  LCodeStdioTapDevState,
} from "./domains/ui-platform/platform.js";
export {
  CUA_PERMISSION_PANEL_COPY_PATH_CHANNEL,
  CUA_PERMISSION_PANEL_DISMISS_CHANNEL,
  CUA_PERMISSION_PANEL_STATE_CHANNEL,
  type CuaAccessibilitySettingsResult,
  type CuaPermissionKind,
  type CuaPermissionPanelMode,
  type CuaPermissionPanelState,
  type OpenCuaPermissionOnboardingOptions,
  type PrepareCuaHelperPermissionDragResult,
} from "./domains/settings/cuaAccessibilitySettings.js";
export type { LCodeTaskCreateResult } from "./domains/session/lcode-task-types.js";
export * from "./domains/session/lcode-task-types.js";
export * from "./domains/session/automation-types.js";
export * from "./domains/session/background-task-control-merge.js";
export * from "./domains/session/background-task-controls.js";
export * from "./domains/session/background-task-notifications.js";
export * from "./domains/providers/lcode-agent-model-state.js";
export * from "./domains/session/task-realtime.js";
export { formatTimestamp, formatLogPrefix } from "./domains/telemetry/log-format.js";
export * from "./domains/providers/model-provider-types.js";
export * from "./domains/providers/model-provider-family.js";
export * from "./domains/providers/provider-family-connection-selection.js";
export * from "./domains/providers/provider-provisioning.js";
export * from "./domains/providers/provider-provisioning-diagnostics.js";
export * from "./domains/providers/custom-model-value.js";
export * from "./domains/providers/model-selection-types.js";
export * from "./domains/providers/model-selection-key.js";
export * from "./domains/providers/model-selection.js";
export * from "./domains/providers/legacy-model-provider-identity.js";
export * from "./domains/providers/official-glm-model-id.js";
export * from "./domains/extensions/skills-types.js";
export * from "./domains/extensions/skill-sync.js";
export * from "./domains/extensions/mcp-sync.js";
export * from "./domains/extensions/plugin-sync.js";
export * from "./domains/extensions/remote-sync.js";
export * from "./domains/extensions/plugin-types.js";
export * from "./domains/extensions/subagents-types.js";
export * from "./domains/extensions/model-plans.js";
export * from "./domains/settings/settings-source.js";
export * from "./domains/settings/settings-errors.js";
export * from "./domains/settings/app-runtime-preferences.js";
export * from "./domains/session/capabilityExposure.js";
export * from "./domains/extensions/command-types.js";
export * from "./domains/extensions/plugin-marketplaces.js";
export * from "./domains/extensions/plugin-identity.js";
export * from "./domains/workspace-git/lineChangeStat.js";
export * from "./domains/telemetry/process-names.js";
export * from "./domains/extensions/mcp.js";
export * from "./domains/runtime-environment/runtime-tool-runtime.js";
export * from "./domains/workspace-git/git.js";
export * from "./domains/workspace-git/gitWorkingTreeFingerprint.js";
export * from "./domains/workspace-git/gitPublish.js";
export * from "./domains/workspace-git/gitNetwork.js";
export * from "./domains/workspace-git/gitWorkspaceOperations.js";
export * from "./domains/workspace-git/gitConflicts.js";
export * from "./domains/workspace-git/gitIntegration.js";
export * from "./domains/workspace-git/gitHistory.js";
export * from "./domains/workspace-git/gitHistoryReset.js";
export * from "./domains/workspace-git/gitCommitReview.js";
export * from "./domains/workspace-git/gitReviewWorkspace.js";
export * from "./domains/session/assistant-message-parts.js";
export * from "./domains/session/lcodePersistedMessageMerge.js";
export * from "./domains/session/tool-call-summary.js";
export * from "./domains/session/tool-identity.js";
export * from "./domains/session/streaming-tool-input-preview.js";
export * from "./domains/session/tool-plan-adapter.js";
export * from "./domains/session/tool-admission.js";
export * from "./domains/session/permission-request-preview.js";
export * from "./domains/settings/settings-sync.js";
export * from "./domains/ui-platform/uuid.js";
export * from "./domains/session/usage-stats.js";
export * from "./domains/settings/forceUpdate.js";
export * from "./domains/runtime-environment/intranetDefaults.js";
export * from "./domains/extensions/hooks.js";
export * from "./domains/providers/openrouter-attribution.js";
export * from "./domains/session/workspaceSessionRestore.js";
export * from "./domains/extensions/skill-scan-policy.js";
export * from "./browser-use/index.js";
export {
  parseSubagentMarkdownSelection,
  formatSubagentMarkdownModel,
} from "./domains/extensions/subagent-markdown-selection.js";
export * from "./domains/telemetry/memoryDiagnostics.js";
export * from "./domains/settings/database-startup.js";
export * from "./domains/ui-platform/startupAnimation.js";
export * from "./domains/telemetry/processResourceTelemetry.js";
export * from "./domains/session/execution-state.js";
export { bashOutputDisplaySchema } from "./domains/session/bash-output-display.js";
export * from "./domains/session/localTtft.js";
export * from "./domains/extensions/pluginStoreOrder.js";
export * from "./domains/extensions/plugin-icon.js";
export * from "./domains/settings/clientConfig.js";
export * from "./domains/settings/lspSettings.js";
export * from "./domains/extensions/pluginStoreOrdering.js";
export * from "./domains/session/session-debug.js";
export { redactFeedbackText } from "./domains/ui-platform/feedbackPrivacy.js";
export type { GitDeleteBranchRequest, GitDeleteBranchResult } from "./domains/workspace-git/git.js";
export { gitDeleteBranchRequestSchema } from "./domains/workspace-git/gitPublish.js";
export * from "./domains/session/goal-evidence.js";
export * from "./domains/providers/provider-accounts.js";
export * from "./domains/providers/provider-account-relay.js";
export * from "./domains/providers/provider-account-quota.js";
export * from "./domains/providers/provider-api-quota.js";
export * from "./domains/session/usage-analytics.js";
export * from "./domains/runtime-environment/networkProxy.js";
export * from "./domains/providers/model-catalog.js";
export * from "./domains/providers/provider-account-checkin.js";
export * from "./domains/workspace-git/sidebarOrganization.js";
export * from "./domains/providers/provider-routing.js";
export * from "./domains/session/legacy-session-recovery.js";
export * from "./domains/workspace-git/gitManagement.js";
export * from "./domains/workspace-git/gitAuthentication.js";
export * from "./domains/workspace-git/gitAgentContext.js";
export * from "./domains/workspace-git/gitAccountOperation.js";
export * from "./domains/session/tool-artifact-uri.js";
export * from "./domains/session/usage-model-aliases.js";
export * from "./domains/ui-platform/quickConversationWindow.js";
export * from "./domains/workspace-git/worktreeCreation.js";
export * from "./domains/providers/provider-execution-policy.js";
export * from "./domains/providers/privacy-ocr-manifest.js";
export * from "./domains/providers/privacy-rules.js";
export * from "./domains/session/promptManagement.js";
export * from "./domains/ui-platform/desktopDialog.js";
export * from "./domains/extensions/instructionFileContract.js";
export * from "./domains/extensions/ruleSuggestions.js";
export * from "./domains/extensions/extension-security-scan.js";
export {
  getProjectPromptFallback,
  listPromptGroups,
  listPromptPlans,
  promptGroupKey,
  promptInstructionMatchesModel,
  readProjectPromptPolicy,
  resolveProjectPromptKey,
  samePromptModel,
  type ProjectPromptPolicy,
} from "./domains/session/promptResolution.js";
export * from "./domains/extensions/ruleBatch.js";
