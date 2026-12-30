import { RemoteProjectDevicesProvider } from "@/features/remote-connection/hooks/useRemoteProjectDevices.js";
import { createRemoteTargetFromSnapshot as targetFromDeviceSnapshot } from "@/features/remote-connection/model/remoteWorkspaceHistory.js";
/* eslint-disable max-lines -- Root 当前集中编排启动和 workspace shell wiring，先保持入口收口避免跨层状态拆散。 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LucideProvider } from "lucide-react";
import {
  APP_RUNTIME_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
  appRuntimePreferencesChangedBroadcastPayloadSchema,
  type RemoteTarget,
} from "@lcode/shared";
import { SharedTooltipProvider } from "@/shared/components/ControlHintTooltip.js";
import { FeedbackHost } from "@/features/feedback/FeedbackHost.js";
import { ModelSelectionLoadErrorNotice } from "@/features/app-shell/bootstrap/ModelSelectionLoadErrorNotice.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { VoiceHostProvider } from "@/features/voice-input/model/VoiceInputAdapterContext.js";
import { useDynamicWorkflowAvailabilityLoader } from "@/features/workflow/hooks/useDynamicWorkflowAvailability.js";
import { DirectoryBrowser } from "@/shared/components/directory-browser/DirectoryBrowser.js";
import { useTabPersistence } from "@/features/app-shell/hooks/useTabPersistence.js";
import { useTokenRefresh } from "@/shared/hooks/useTokenRefresh.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { SSHDialog } from "@/features/remote-connection/SSHDialog.js";
import { LazySettingsPage as SettingsPage } from "@/features/app-shell/bootstrap/LazySettingsPage.js";
import { WelcomeScreen, type LoginCompleteReason } from "./WelcomeScreen.js";
import { setDefaultFileDisplayBasePath } from "@/features/file-explorer/model/FileDisplay.js";
import { setPendingSettingsSection } from "@/features/settings/shell/model/settingsNavigation.js";
import {
  readRendererLaunchTimings,
  shouldReportLaunchToInput,
} from "@/shared/lib/launchToInputReport.js";
import { reportUiLaunchToInput } from "@/shared/lib/uiPerfArmsTelemetry.js";
import { countAllUnreadTasks } from "@/features/sidebar/model/unreadTaskCount.js";
import {
  isProviderStartupSyncPending,
  shouldEnableProviderAvailabilityLoginEntryGuard,
  shouldResolveProviderStartupState,
  shouldBlockRootRender,
  shouldRenderWebStartupFallback,
  shouldShowRootStartupLoading,
  shouldOpenFallbackWorkspaceAfterCreate,
} from "@/features/app-shell/model/rootStartupGate.js";
import { StoreProvider, useLCodeStore } from "@/shared/store/StoreProvider.js";
import { setMcpStorePlatform } from "@/features/settings/plugins-mcp/store/mcpStore.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import {
  TabStoreProvider,
  useTabStore,
  useTabStoreApi,
} from "@/features/app-shell/store/TabStoreProvider.js";
import { isSettingsTab, isWorkspaceTab } from "@/features/app-shell/store/tabStore.js";
import { logger } from "@/shared/lib/logger.js";
import { RootShell } from "@/features/app-shell/bootstrap/RootShell.js";
import { RootWorkspaceContent } from "@/features/app-shell/bootstrap/RootWorkspaceContent.js";
import { resolveCreatedRemoteProjectTarget } from "@/features/app-shell/bootstrap/createdRemoteProjectTarget.js";
import { useRootWorkspaceShellTarget } from "@/features/app-shell/bootstrap/useRootWorkspaceShellTarget.js";
import { OccupationOnboarding } from "@/features/onboarding/OccupationOnboarding.js";
import { OnboardingDialog } from "@/features/onboarding/OnboardingDialog.js";
import { GitBackupWelcomeDialog } from "@/features/git/backup/GitBackupWelcomeDialog.js";
import { useRemoteWorkspaceHistory } from "@/features/app-shell/bootstrap/useRemoteWorkspaceHistory.js";
import { useRemoteDeviceManagement } from "@/features/settings/remote-control/hooks/useRemoteDeviceManagement.js";
import { useProjectWorkspacePreparation } from "@/features/sidebar/hooks/useProjectWorkspacePreparation.js";
import type { RemoteDeviceConnectionIntent } from "@/features/settings/remote-control/hooks/useRemoteDeviceProfiles.js";
import { useWindowWorkspaceReconnect } from "@/features/remote-connection/hooks/useWindowWorkspaceReconnect.js";
import { useRemoteWorkspaceTabLifecycle } from "@/features/app-shell/bootstrap/useRemoteWorkspaceTabLifecycle.js";
import { useRootProviderStateRefresh } from "@/features/app-shell/bootstrap/useRootProviderStateRefresh.js";
import { useModelSelectionServiceView } from "@/features/settings/providers/hooks/useModelSelectionView.js";
import { useRootProviderSettingsSnapshot } from "@/features/app-shell/bootstrap/useRootProviderSettingsSnapshot.js";
import { useRootOAuthEffects } from "@/features/app-shell/bootstrap/useRootOAuthEffects.js";
import { consumeLcodeJwtInvalidRestartMarker } from "@/features/app-shell/bootstrap/lcodeJwtInvalidRestartMarker.js";
import { useDesktopNativeThemeSync } from "@/features/app-shell/bootstrap/useDesktopNativeThemeSync.js";
import { useRootPlatformEffects } from "@/features/app-shell/bootstrap/useRootPlatformEffects.js";
import { useDesktopAssistantRootBridge } from "@/features/desktop-assistant/useDesktopAssistantRootBridge.js";
import { useRootWorkspaceActions } from "@/features/app-shell/bootstrap/useRootWorkspaceActions.js";
import {
  RemoteBrowserNavigationScopeContext,
  useRemoteBrowserNavigationPersistence,
} from "@/features/browser-use/hooks/useRemoteBrowserNavigationPersistence.js";
import { useRemoteBrowserNavigationStore } from "@/features/browser-use/store/remoteBrowserNavigationStore.js";
import { registerBaseWorkspaceServices } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import type { RootProps } from "@/features/app-shell/bootstrap/types.js";
import { DiffsWorkerPoolProvider } from "@/features/preview/workers/DiffsWorkerPoolProvider.js";
import { useWorkspaceCacheReclamation } from "@/features/app-shell/hooks/useWorkspaceCacheReclamation.js";
import { ScopedErrorBoundary } from "@/shared/components/ErrorBoundary.js";
import { useRemoteConnectionLogs } from "@/features/remote-connection/hooks/useRemoteConnectionLogs.js";
import {
  CODE_COMMENT_REMOVE_BROADCAST_CHANNEL,
  CODE_COMMENT_PREVIEW_RESTORE_BROADCAST_CHANNEL,
  isCodeCommentPayload,
  isCodeCommentRemovePayload,
  markCodeCommentRemoved,
} from "@/features/conversation/model/codeCommentContext.js";
import { useCodeCommentPreviewStore } from "@/features/conversation/store/codeCommentPreviewStore.js";
import { setUiPerfArmsReporter } from "@/shared/lib/uiPerfArmsTelemetry.js";
import { setSessionOpenArmsReporter } from "@/features/conversation/model/sessionOpenArmsTelemetry.js";
import { setSendFunnelArmsReporter } from "@/features/composer/model/sendFunnelArmsTelemetry.js";
import { RootStartupLoading } from "@/features/app-shell/bootstrap/RootStartupLoading.js";
import { resolveStartupSurface } from "@/features/app-shell/bootstrap/startupSurface.js";
import { resolveProviderAvailabilityState } from "@/features/settings/providers/model/modelProviderAvailability.js";
import { useProviderAvailabilityLoginEntryGuard } from "@/features/app-shell/bootstrap/useProviderAvailabilityLoginEntryGuard.js";
import { ensureProviderFamilyDomainMigration } from "@/features/settings/providers/model/providerFamilyDomainMigration.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { bindDesktopContextClose } from "./bootstrap/desktopContextClose.js";
import { AssistantCodeCommentFeatureProvider } from "@/features/conversation/cards/AssistantCodeCommentFeatureProvider.js";
import { RemoteMobileHostBridge } from "@/features/app-shell/remote-client/RemoteMobileHostBridge.js";
import {
  disposeConversationTelemetrySupervisors,
  reconcileConversationTelemetryWorkspaceScopes,
} from "@/features/conversation/telemetry/ConversationTelemetryAttachment.js";

const DEFAULT_LUCIDE_STROKE_WIDTH = 1.5;
interface RemoteConnectionOpenPreference {
  preferredKind?: RemoteTarget["kind"];
  preferredWslDistro?: string;
  preferredTarget?: RemoteTarget;
  connectOnOpen?: boolean;
  deviceIntent?: RemoteDeviceConnectionIntent;
}

type WelcomeScreenOpenReason =
  | "startup-provider-required"
  | "manual-login"
  | "provider-request"
  | "logout-provider-required"
  | "session-expired";

/**
 * Root —— 应用根组件
 *
 * 外层挂载 StoreProvider（连接广播服务）+ TabStoreProvider，内层处理认证和路由。
 */
export function Root(props: RootProps) {
  return (
    <LucideProvider strokeWidth={DEFAULT_LUCIDE_STROKE_WIDTH}>
      {/* 根层统一注入 Lucide 默认 strokeWidth=1.5，并保留单处显式 strokeWidth 覆盖能力。 */}
      <SharedTooltipProvider>
        {/* 根层共享 TooltipProvider，避免切换任务时按消息数重复创建 Radix 上下文树。 */}
        <ServiceProvider services={props.services}>
          <PlatformProvider platform={props.platform}>
            <StoreProvider
              broadcastService={props.services.broadcastService}
              initialIsRestoringOAuthSession
            >
              <TabStoreProvider>
                <RemoteMobileHostBridge enabled={Boolean(props.remoteBrowserNavigationScope)} />
                <DiffsWorkerPoolProvider>
                  <AssistantCodeCommentFeatureProvider
                    enabled={props.assistantCodeCommentCardsEnabled}
                  >
                    <RemoteBrowserNavigationScopeContext.Provider
                      value={props.remoteBrowserNavigationScope}
                    >
                      <VoiceHostProvider disabled={Boolean(props.remoteBrowserNavigationScope)}>
                        <RootInner {...props} />
                      </VoiceHostProvider>
                    </RemoteBrowserNavigationScopeContext.Provider>
                  </AssistantCodeCommentFeatureProvider>
                </DiffsWorkerPoolProvider>
              </TabStoreProvider>
            </StoreProvider>
          </PlatformProvider>
        </ServiceProvider>
      </SharedTooltipProvider>
    </LucideProvider>
  );
}

function RootInner({
  services,
  platform,
  initialWorkspaceAbsPath,
  unavailableWorkspacePath,
  initialWorkspaceIdentity,
  initialWorkspacePurpose,
  initialTaskId,
  isDesktop,
  isMacDesktop,
  isWindowsDesktop,
  restoreSession = true,
  remoteBrowserNavigationScope,
  supportsSettings = true,
  allowOpenWorkspace = true,
  preferDirectoryBrowser,
  supportsEmbeddedBrowser: explicitSupportsEmbeddedBrowser,
  allowRemoteWorkspace = true,
  initialWorkspaceLoadingFallback,
  onStartupSurfaceChange,
}: RootProps) {
  useEffect(() => {
    // 修复依据：Web 端 createWebPlatform 的 MCP 方法是空桩，只有 Electron 桌面端才注册桌面原生目录服务，
    // 否则 Web 端本地工作区会被路由到空桩而无法增删改 MCP 服务器。
    setMcpStorePlatform(isDesktop ? platform : null);
    // 对话 UI perf 只属于 desktop-continuous；Web/mobile 即使能看到权威状态也不装 reporter。
    setUiPerfArmsReporter(isDesktop ? platform : null);
    setSessionOpenArmsReporter(isDesktop ? platform : null);
    // 发送漏斗同理：只在 Electron 桌面端上报，Web/mobile 的 reportArmsCustomEvent 是空实现。
    setSendFunnelArmsReporter(isDesktop ? platform : null);
    return () => {
      setMcpStorePlatform(null);
      setUiPerfArmsReporter(null);
      setSessionOpenArmsReporter(null);
      setSendFunnelArmsReporter(null);
    };
  }, [isDesktop, platform]);

  useEffect(
    () => () => {
      disposeConversationTelemetrySupervisors();
    },
    [],
  );

  // 动态工作流灰度快照的唯一取数点：
  // 放在 app 级 ServiceProvider 这一层取一次，自动化页与 run 面板只读。消费方可能位于
  // 工作区级 ServiceProvider 内（远程 Host 的 accessor），由它们取数会拿到另一台 Host 的答案。
  useDynamicWorkflowAvailabilityLoader(services.applicationConfigService);

  const { intl, locale } = useLCodeIntl();
  const theme = useLCodeStore((state) => state.theme);
  const user = useLCodeStore((state) => state.user);
  const isRestoringOAuthSession = useLCodeStore((state) => state.isRestoringOAuthSession);
  const setUser = useLCodeStore((state) => state.setUser);
  const setIsRestoringOAuthSession = useLCodeStore((state) => state.setIsRestoringOAuthSession);
  const setOAuthError = useLCodeStore((state) => state.setOAuthError);
  const oauthPollingActive = useLCodeStore((state) => state.oauthPollingActive);
  const setOAuthPollingActive = useLCodeStore((state) => state.setOAuthPollingActive);
  const markOAuthSuccess = useLCodeStore((state) => state.markOAuthSuccess);
  const {
    settings: appSettings,
    refresh: refreshAppSettings,
    update: updateAppSettings,
  } = useSettings();
  const [welcomeScreenOpenReason, setWelcomeScreenOpenReason] =
    useState<WelcomeScreenOpenReason | null>(() =>
      remoteBrowserNavigationScope
        ? useRemoteBrowserNavigationStore.getState().hasEntered
          ? null
          : "startup-provider-required"
        : consumeLcodeJwtInvalidRestartMarker()
          ? "session-expired"
          : null,
    );
  const [providerFamilyDomainMigrationComplete, setProviderFamilyDomainMigrationComplete] =
    useState(false);
  const loginEntryRequest = useLCodeStore((state) => state.loginEntryRequest);
  const rootModelSelectionRead = useModelSelectionServiceView(services.modelSelectionService);
  const rootModelSelectionView =
    rootModelSelectionRead.state.status === "ready" ? rootModelSelectionRead.state.view : null;
  const rootModelSelectionErrorNode =
    rootModelSelectionRead.state.status === "error" ? (
      <ModelSelectionLoadErrorNotice
        error={rootModelSelectionRead.state.error}
        onRetry={rootModelSelectionRead.reload}
      />
    ) : null;
  const readRootModelSelectionView = useCallback(
    () => services.modelSelectionService.getView(),
    [services.modelSelectionService],
  );
  const [remoteConnectionDialogOpen, setRemoteConnectionDialogOpen] = useState(false);
  const [remoteConnectionOpenPreference, setRemoteConnectionOpenPreference] =
    useState<RemoteConnectionOpenPreference | null>(null);
  const [directoryBrowserOpen, setDirectoryBrowserOpen] = useState(false);
  const [remoteConnectionInProgress, setRemoteConnectionInProgress] = useState(false);
  const [remoteConnectionRequestId, setRemoteConnectionRequestId] = useState<string | null>(null);
  const [isCreatingFallbackWorkspace, setIsCreatingFallbackWorkspace] = useState(false);
  const { connectionLogs: remoteConnectionLogs, resetConnectionLogs: resetRemoteConnectionLogs } =
    useRemoteConnectionLogs(remoteConnectionRequestId);
  const [isBootstrappingInitialWorkspace, setIsBootstrappingInitialWorkspace] = useState(
    Boolean(initialWorkspaceAbsPath),
  );
  const acknowledgingReleaseNotesVersionRef = useRef<string | null>(null);
  const previousRemoteConnectionInProgressRef = useRef(false);
  const didRequestFallbackWorkspaceRef = useRef(false);
  const rootInnerMountedRef = useRef(true);
  const [hasEnteredNativeThemeSyncSurface, setHasEnteredNativeThemeSyncSurface] = useState(false);

  useEffect(() => {
    return () => {
      rootInnerMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const disposable = services.broadcastService.onMessage((message) => {
      if (message.channel === APP_RUNTIME_PREFERENCES_CHANGED_BROADCAST_CHANNEL) {
        const parsed = appRuntimePreferencesChangedBroadcastPayloadSchema.safeParse(
          message.payload,
        );
        if (!parsed.success) {
          logger.warn("[settings] 丢弃无效的运行时偏好广播", {
            issues: parsed.error.issues,
          });
          return;
        }
        void refreshAppSettings();
        void services.lcodeAgentService.syncAppRuntimePreferences(parsed.data).catch((error) => {
          logger.warn("[settings] 同步跨窗口运行时偏好失败", error);
        });
        return;
      }

      if (message.channel === CODE_COMMENT_PREVIEW_RESTORE_BROADCAST_CHANNEL) {
        if (!isCodeCommentPayload(message.payload) || !message.payload.id) {
          return;
        }
        useCodeCommentPreviewStore.getState().restoreCommentFromAttachment({
          ...message.payload,
          id: message.payload.id,
        });
        return;
      }

      if (message.channel !== CODE_COMMENT_REMOVE_BROADCAST_CHANNEL) {
        return;
      }

      if (!isCodeCommentRemovePayload(message.payload)) {
        return;
      }

      // 关闭文件 tab 后 PreviewPane 会卸载，不能再依赖 PreviewPane 自己监听跨窗口清理事件。
      // 这里在 Root 生命周期内同步清理 renderer 级 preview store，避免发送后重新打开文件又恢复旧 comment。
      markCodeCommentRemoved(message.payload);
      useCodeCommentPreviewStore.getState().removeCommentBySource(message.payload);
    });

    return () => {
      disposable.dispose();
    };
  }, [refreshAppSettings, services.broadcastService, services.lcodeAgentService]);

  useEffect(() => {
    if (!appSettings) {
      return;
    }
    void services.lcodeAgentService
      .syncAppRuntimePreferences({
        askUserQuestionAutoResolutionEnabled:
          appSettings.askUserQuestionAutoResolutionEnabled !== false,
        modelIoFullRetentionEnabled: appSettings.modelIoFullRetentionEnabled === true,
      })
      .catch((error) => {
        logger.warn("[settings] 初始化运行时偏好失败", error);
      });
  }, [
    appSettings?.askUserQuestionAutoResolutionEnabled,
    appSettings?.modelIoFullRetentionEnabled,
    services.lcodeAgentService,
  ]);

  const tabs = useTabStore((state) => state.tabs);
  const windowWorkspaceTabs = useMemo(() => tabs.filter(isWorkspaceTab), [tabs]);
  useWorkspaceCacheReclamation(windowWorkspaceTabs);
  const activeTabId = useTabStore((state) => state.activeTabId);
  const activeWorkspacePath = useTabStore((state) => state.activeWorkspacePath);
  const activeWorkspaceIdentity = useTabStore((state) => state.activeWorkspaceIdentity);
  const activeTab = activeTabId ? (tabs.find((tab) => tab.id === activeTabId) ?? null) : null;
  const activeWorkspaceTab = activeTab && isWorkspaceTab(activeTab) ? activeTab : null;
  const isSettingsTabActive = activeTab ? isSettingsTab(activeTab) : false;
  const {
    workspaceShellPath,
    workspaceShellIdentity,
    workspaceShellRemoteTarget,
    workspaceScopedServices,
    effectiveWorkspaceRemoteSessionId,
  } = useRootWorkspaceShellTarget({
    activeWorkspaceTab,
    activeWorkspacePath,
    activeWorkspaceIdentity,
    workspaceTabs: windowWorkspaceTabs,
  });

  const localWorkspacePathForRemoteConnection = useTabStore((state) => {
    const activeTab = state.activeTabId
      ? state.tabs.find((tab) => tab.id === state.activeTabId)
      : null;
    if (
      !activeTab ||
      !isWorkspaceTab(activeTab) ||
      activeTab.remoteSessionId ||
      activeTab.remoteTarget ||
      activeTab.workspaceIdentity ||
      activeTab.workspacePurpose === "conversation"
    ) {
      return undefined;
    }
    return activeTab.workspacePath;
  });
  const totalUnreadTaskCount = useLCodeSessionStore((state) =>
    countAllUnreadTasks(state.workspaces),
  );
  const addTab = useTabStore((state) => state.addTab);
  const activateTabByPath = useTabStore((state) => state.activateTabByPath);
  const tabStoreApi = useTabStoreApi();
  const browserNavigation = useRemoteBrowserNavigationPersistence({
    scope: remoteBrowserNavigationScope,
    services,
    tabStoreApi,
  });
  const handleOpenGitBackupSettings = useCallback(() => {
    // 设置 tab 只覆盖当前工作区，保留原 tab 的 identity、attachment 与 remoteTarget 路由。
    setPendingSettingsSection("gitBackup");
    tabStoreApi.getState().openSettingsTab();
  }, [tabStoreApi]);
  const refreshProviderState = useRootProviderStateRefresh(services);
  useRootProviderSettingsSnapshot(services);
  useEffect(() => {
    let disposed = false;

    void (async () => {
      try {
        await ensureProviderFamilyDomainMigration(services);
      } catch (error) {
        logger.warn("[Root] provider family domain 迁移失败，继续启动", {
          error,
        });
      } finally {
        if (!disposed) {
          setProviderFamilyDomainMigrationComplete(true);
          try {
            await refreshAppSettings();
            await refreshProviderState();
          } catch (refreshError) {
            logger.warn("[Root] provider family domain 迁移后刷新状态失败", {
              error: refreshError,
            });
          }
        }
      }
    })();

    return () => {
      disposed = true;
    };
  }, [refreshAppSettings, refreshProviderState, services]);

  const shouldPreferDirectoryBrowser = Boolean(preferDirectoryBrowser);
  const supportsEmbeddedBrowser = explicitSupportsEmbeddedBrowser ?? Boolean(isDesktop);
  const isResolvingStartupAuthState = isRestoringOAuthSession;
  const rootProviderAvailability = resolveProviderAvailabilityState({
    modelSelectionView: rootModelSelectionView,
  });
  const providerStartupSyncPending = isProviderStartupSyncPending({
    providerFamilyDomainMigrationComplete,
    modelSelectionViewHydrated:
      rootProviderAvailability.hydrated || rootModelSelectionRead.state.status === "error",
  });
  const providerAvailabilityLoginEntryGuardEnabled =
    !remoteBrowserNavigationScope && shouldEnableProviderAvailabilityLoginEntryGuard();
  const { startupCheckCompleted: providerAvailabilityStartupCheckCompleted } =
    useProviderAvailabilityLoginEntryGuard({
      enabled: providerAvailabilityLoginEntryGuardEnabled,
      user,
      isRestoringOAuthSession: isResolvingStartupAuthState || providerStartupSyncPending,
      providerFamilyDomain: appSettings?.providerFamilyDomain,
      modelSelectionView: rootModelSelectionView,
      modelSelectionError:
        rootModelSelectionRead.state.status === "error"
          ? rootModelSelectionRead.state.error
          : undefined,
      refreshProviderState,
      readModelSelectionView: readRootModelSelectionView,
      setLoginEntryOpen: (open) => {
        setWelcomeScreenOpenReason((currentReason) => {
          if (open) {
            return "startup-provider-required";
          }
          // JWT 过期提示确认后会先写入 session-expired，随后 provider
          // 启动门禁以 open=false 收尾。这里若无条件清空，会覆盖重新登录页并回到工作区。
          // 门禁只能关闭自己拥有的启动登录态，不能清理其它交互来源的 reason。
          return currentReason === "startup-provider-required" ? null : currentReason;
        });
      },
    });
  const isResolvingProviderStartupState = shouldResolveProviderStartupState({
    providerStartupSyncPending,
    providerAvailabilityStartupCheckCompleted,
  });
  const isStartupProviderLoginEntryOpen = welcomeScreenOpenReason === "startup-provider-required";
  // 首次安装时 provider 登录入口判定晚于 workspace 注入，ChatView 会先 mount 并触发草稿预热。
  // 这里把 provider 启动检查纳入 workspace 恢复门禁，避免未连接账号前启动 LCode session。
  const canRestoreWorkspaceSession =
    !isResolvingStartupAuthState &&
    !isResolvingProviderStartupState &&
    !isStartupProviderLoginEntryOpen;

  useEffect(() => {
    // 跨 workspace 任务列表需要一个稳定的“本地/root services”入口。
    // 桌面端 renderer 启动时会注册一次，但 Web 和测试入口也会直接挂 Root；
    // 这里再以 Root props 兜底注册，避免当前激活远端 workspace 时本地列表误用远端 host。
    registerBaseWorkspaceServices(services);
  }, [services]);

  const handleOpenRemoteConnection = useCallback(
    (preference?: RemoteConnectionOpenPreference) => {
      if (!remoteConnectionInProgress) setRemoteConnectionOpenPreference(preference ?? null);
      setRemoteConnectionDialogOpen(true);
    },
    [remoteConnectionInProgress],
  );
  const handleOpenDirectoryBrowser = useCallback(() => {
    setDirectoryBrowserOpen(true);
  }, []);
  const handleReauthenticationRequired = useCallback(() => {
    setWelcomeScreenOpenReason("session-expired");
  }, []);
  const {
    setWorkspaceActionError,
    startDraftInWorkspace,
    startNewTaskFromActiveWorkspace,
    handleLogout,
    handleSelectProject,
    handleSelectConversationWorkspace,
    handleResolveConversationWorkspace,
    handleEnsureConversationWorkspace,
    handleCreateConversationTask,
    handleOpenWorkspace,
    handleCreateLocalProject,
    handleRemoveLocalProject,
    handleCreateScratchWorkspace,
    handleCreateTask,
    handleBackFromSettings,
  } = useRootWorkspaceActions({
    intl,
    platform,
    services,
    tabStoreApi,
    addTab,
    supportsSettings,
    allowOpenWorkspace,
    preferDirectoryBrowser: shouldPreferDirectoryBrowser,
    openDirectoryBrowser: handleOpenDirectoryBrowser,
    refreshProviderState,
    updateAppSettings,
    setOAuthError,
    setUser,
    onProviderFamilyDomainClearedAfterLogout: () => {
      setWelcomeScreenOpenReason("logout-provider-required");
    },
    userId: user?.id,
    workbenchGroupClientMode: remoteBrowserNavigationScope ? "web-remote-replayable" : undefined,
    onOpenRemoteConnection: allowRemoteWorkspace ? handleOpenRemoteConnection : undefined,
  });
  const handleRemoteWorkspaceActivated = useCallback(
    ({
      workspacePath,
      workspaceIdentity,
    }: {
      workspacePath: string;
      workspaceIdentity: string;
    }) => {
      startDraftInWorkspace(workspacePath, workspaceIdentity);
    },
    [startDraftInWorkspace],
  );

  const {
    remoteWorkspaceSessions,
    reconnectingRemoteWorkspaceKeys,
    remoteWorkspaceErrorByWorkspaceKey,
    reconnectingRemoteWorkspaceLogsByWorkspaceKey,
    buildPersistedTabPatch,
    restorePersistedSession,
    handleCancelRemoteProject,
    handleSelectRemoteProject,
    handleConnectRemote,
    bindRemoteWorkspaceSessionContext,
    handleReconnectRemoteWorkspace,
    handleRemoteWorkspaceTabsClosed,
    handleRemoveRemoteProject,
    handleOpenRemoteWorkspaceFromHistory,
    retainRemoteDeviceConnection,
  } = useRemoteWorkspaceHistory({
    intl,
    services,
    platform,
    supportsSettings,
    allowRemoteWorkspace,
    // conversation backing workspace 只属于本地桌面主恢复链路；远程窗口和手机
    // shared-host attachment 不能因此创建独立本地 runtime 或改变 replayable 边界。
    ensureConversationWorkspaceOnRestore: isDesktop && restoreSession && !initialWorkspaceIdentity,
    deferInactiveWorkspaceRestore: isDesktop && restoreSession && !initialWorkspaceIdentity,
    unavailableWorkspacePath,
    tabStoreApi,
    activateTabByPath,
    addTab,
    onWorkspaceActivated: handleRemoteWorkspaceActivated,
    onRemoveProjectDefinition: handleRemoveLocalProject,
  });

  const remoteDevices = useRemoteDeviceManagement({
    history: remoteWorkspaceSessions,
    connectingKeys: reconnectingRemoteWorkspaceKeys,
    logs: reconnectingRemoteWorkspaceLogsByWorkspaceKey,
    open: handleOpenRemoteConnection,
    reconnect: handleReconnectRemoteWorkspace,
    disconnect: handleCancelRemoteProject,
    openProject: handleOpenRemoteWorkspaceFromHistory,
    retain: retainRemoteDeviceConnection,
  });

  const windowWorkspaceReconnect = useWindowWorkspaceReconnect({
    services,
    tabs: tabStoreApi,
    isDesktop: Boolean(isDesktop),
    browserScope: remoteBrowserNavigationScope,
    desktopReconnect: handleReconnectRemoteWorkspace,
  });
  const workspaceReconnectPendingKeys = useMemo(
    () => [...reconnectingRemoteWorkspaceKeys, ...windowWorkspaceReconnect.pendingKeys],
    [reconnectingRemoteWorkspaceKeys, windowWorkspaceReconnect.pendingKeys],
  );
  const prepareProjectWorkspace = useProjectWorkspacePreparation({
    services,
    connect: handleConnectRemote,
    bindContext: bindRemoteWorkspaceSessionContext,
    dispose: handleCancelRemoteProject,
    retain: retainRemoteDeviceConnection,
    reconnect: windowWorkspaceReconnect.reconnect,
    isDesktop: Boolean(isDesktop),
  });
  const workspaceReconnectErrors = useMemo(
    () => ({ ...remoteWorkspaceErrorByWorkspaceKey, ...windowWorkspaceReconnect.errors }),
    [remoteWorkspaceErrorByWorkspaceKey, windowWorkspaceReconnect.errors],
  );

  useEffect(() => {
    // fileDisplay 默认不传 basePath 时需要落到“当前激活 workspace”。
    // 之前纯工具层拿不到窗口内的 workspace 上下文，只能退回绝对路径，导致 mention / 文件展示在输入框里不够简洁。
    // 这里由 Root 在 workspace 切换时同步一份当前上下文，既保留工具层复用性，也不把 Zustand 依赖硬塞进工具函数。
    setDefaultFileDisplayBasePath(activeWorkspacePath);
  }, [activeWorkspacePath]);

  useEffect(() => {
    if (!activeWorkspacePath) {
      return;
    }

    setWorkspaceActionError(null);
  }, [activeWorkspacePath, setWorkspaceActionError]);

  const { isRestoring, hasCompletedInitialRestore, hasCompletedFullRestore } = useTabPersistence({
    settingService: supportsSettings ? services.settingService : undefined,
    // 首次安装未连接账号时，provider 登录入口判定会晚于 workspace 恢复。
    // 如果这里先恢复 workspace，ChatView mount 会触发草稿 session 预热并在登录页背后报错。
    restoreSession: restoreSession && canRestoreWorkspaceSession,
    persistSession: !remoteBrowserNavigationScope && restoreSession && canRestoreWorkspaceSession,
    syncRecentProjects: !remoteBrowserNavigationScope,
    restorePersistedSession: remoteBrowserNavigationScope
      ? browserNavigation.restore
      : restorePersistedSession,
    buildPersistPatch: buildPersistedTabPatch,
  });

  useEffect(() => {
    if (
      remoteBrowserNavigationScope &&
      canRestoreWorkspaceSession &&
      hasCompletedFullRestore &&
      !isBootstrappingInitialWorkspace &&
      !isCreatingFallbackWorkspace &&
      workspaceShellPath &&
      !welcomeScreenOpenReason
    ) {
      browserNavigation.beginRemembering();
    }
  }, [
    remoteBrowserNavigationScope,
    canRestoreWorkspaceSession,
    hasCompletedFullRestore,
    isBootstrappingInitialWorkspace,
    isCreatingFallbackWorkspace,
    workspaceShellPath,
    welcomeScreenOpenReason,
    browserNavigation.beginRemembering,
  ]);

  // 项目注册表是持久化事实，打开标签页只是窗口投影。启动门禁尚未放行时，
  // hook 的“无需恢复”完成态也可能为 true；据此清理空 tab 会误删项目及恢复记录。
  // 启动不产生项目删除命令，只有用户明确移除才沿 handleRemoveLocalProject 持久化。

  useEffect(() => {
    if (!isDesktop || !hasCompletedFullRestore) return;
    // Bug 原因：active-first 的单 workspace 只是 Renderer 首屏投影，若立刻对外同步，
    // 会短暂撤销其他 workspace 的 telemetry scope。完整补齐后才能发布全量集合。
    reconcileConversationTelemetryWorkspaceScopes(
      windowWorkspaceTabs.map((tab) => ({
        workspacePath: tab.workspacePath,
        ...(tab.workspaceIdentity ? { workspaceIdentity: tab.workspaceIdentity } : {}),
        ...(tab.remoteSessionId ? { remoteSessionId: tab.remoteSessionId } : {}),
      })),
    );
  }, [hasCompletedFullRestore, isDesktop, windowWorkspaceTabs]);

  const { tryRefresh, clearCredentials } = useTokenRefresh();
  void tryRefresh;
  void clearCredentials;
  // CF 浏览位置需先异步验证，恢复期间同样保留完整 loading，不能挂载中间项目/草稿。
  // 此处只扩展渲染门禁，不改变平台能力或 web-remote-replayable 的服务边界。
  const isStartupRenderBlocked = shouldShowRootStartupLoading({
    isDesktop: isDesktop || Boolean(remoteBrowserNavigationScope),
    welcomeScreenOpen: Boolean(welcomeScreenOpenReason),
    isResolvingStartupAuthState,
    isResolvingProviderStartupState,
    isRestoring,
    isBootstrappingInitialWorkspace: isBootstrappingInitialWorkspace || isCreatingFallbackWorkspace,
  });

  const launchReportedRef = useRef(false);
  const startupSurface = resolveStartupSurface({
    blocked: isStartupRenderBlocked,
    hasWorkspace: Boolean(workspaceShellPath) || isSettingsTabActive,
    welcome: isStartupProviderLoginEntryOpen,
    attention: Boolean(
      (welcomeScreenOpenReason && !isStartupProviderLoginEntryOpen) ||
      rootModelSelectionErrorNode ||
      remoteConnectionDialogOpen ||
      directoryBrowserOpen,
    ),
  });
  useEffect(() => {
    onStartupSurfaceChange?.(startupSurface);
  }, [startupSurface, onStartupSurfaceChange]);
  useEffect(() => {
    if (
      !shouldReportLaunchToInput({
        isStartupRenderBlocked,
        welcomeScreenOpen: Boolean(welcomeScreenOpenReason),
        alreadyReported: launchReportedRef.current,
      })
    ) {
      return;
    }
    launchReportedRef.current = true;
    const timings = readRendererLaunchTimings();
    if (!timings || !timings.marks) {
      return; // 锚点缺失(非桌面/未注入 marks),整批跳过
    }
    reportUiLaunchToInput({
      marks: timings.marks,
      rendererStart: timings.rendererStart,
      reactCommit: timings.reactCommit,
      inputReady: Date.now(), // T6
      sessionId: `launch-${timings.marks.createdAt}`,
    });
  }, [isStartupRenderBlocked, welcomeScreenOpenReason]);

  useDesktopAssistantRootBridge({
    platform,
    locale,
    isDesktop,
    activeWorkspacePath,
    activeWorkspaceIdentity,
    activateTabByPath,
  });

  useRootPlatformEffects({
    initialWorkspaceAbsPath,
    initialWorkspaceIdentity,
    initialWorkspacePurpose,
    initialTaskId,
    // 系统右键/Service 冷启动传入 initialWorkspacePath 时，必须先恢复历史 tabs，
    // 再把目标 workspace 合并并激活。否则先 addTab 会被 restoreTabs 整体替换掉；
    // 直接禁用 restoreSession 又会让其他 workspace 全部消失。
    canBootstrapInitialWorkspace: canRestoreWorkspaceSession && hasCompletedInitialRestore,
    addTab,
    setIsBootstrappingInitialWorkspace,
    platform,
    activateTabByPath,
    startDraftInWorkspace,
    startNewTaskFromActiveWorkspace,
    openWorkspace: handleOpenWorkspace,
    openWorkspacePath: (path) => {
      void handleSelectProject(path);
    },
    setWorkspaceActionError,
    allowOpenWorkspace,
    isDesktop,
    locale,
    tabs,
    activeWorkspacePath,
    activeWorkspaceIdentity,
    reconnectingRemoteWorkspaceKeys,
    remoteWorkspaceErrorByWorkspaceKey,
    totalUnreadTaskCount,
    hasCompletedFullTabRestore: hasCompletedFullRestore,
    intl,
    isRestoringOAuthSession: isResolvingStartupAuthState || providerStartupSyncPending,
  });

  useEffect(
    () => bindDesktopContextClose(platform, tabStoreApi, isMacDesktop),
    [platform, tabStoreApi, isMacDesktop],
  );

  useRootOAuthEffects({
    accountIntentKey: JSON.stringify([
      user?.id,
      appSettings?.providerFamilyDomain,
      appSettings?.providerFamilyConnectionSelections,
    ]),
    platform,
    services,
    refreshProviderState,
    refreshAppSettings,
    setUser,
    setIsRestoringOAuthSession,
    setOAuthError,
    oauthPollingActive,
    setOAuthPollingActive,
    markOAuthSuccess,
    onReauthenticationRequired: handleReauthenticationRequired,
  });

  useEffect(
    () =>
      platform.onPostUpdateReleaseNotes((payload) => {
        logger.info("[Root] 收到更新说明，改为静默确认", {
          version: payload.version,
          title: payload.title,
        });
        if (acknowledgingReleaseNotesVersionRef.current === payload.version) {
          return;
        }

        // 自动更新每次命中待展示 release notes 都会走到这里，
        // 之前 Root 会立刻把 payload 送进对话框状态，导致用户每次更新都被强制弹窗打断。
        // 这次需求只移除弹窗本身，因此这里改成收到后直接静默 ack，
        // 既不影响“更新已下载”按钮/菜单/安装链路，也避免 pending 状态残留到下次启动后再次触发。
        acknowledgingReleaseNotesVersionRef.current = payload.version;
        void platform
          .acknowledgePostUpdateReleaseNotes(payload.version)
          .then(() => {
            logger.info("[Root] 更新说明已静默确认", {
              version: payload.version,
            });
          })
          .catch((error) => {
            logger.error("[Root] 更新说明静默确认失败", {
              version: payload.version,
              error,
            });
          })
          .finally(() => {
            if (acknowledgingReleaseNotesVersionRef.current === payload.version) {
              acknowledgingReleaseNotesVersionRef.current = null;
            }
          });
      }),
    [platform],
  );

  const canEnterNativeThemeSyncSurface = Boolean(
    !isStartupRenderBlocked &&
    !welcomeScreenOpenReason &&
    (workspaceShellPath || isSettingsTabActive),
  );

  useEffect(() => {
    if (!canEnterNativeThemeSyncSurface) {
      return;
    }

    // macOS nativeTheme 会影响窗口 vibrancy。这里等 RootStartupLoading
    // 真正退出并进入主界面/设置页后一轮再允许同步，避免启动壳背景被应用主题提前改写。
    setHasEnteredNativeThemeSyncSurface(true);
  }, [canEnterNativeThemeSyncSurface]);

  useDesktopNativeThemeSync({
    enabled: hasEnteredNativeThemeSyncSurface,
    isDesktop,
    platform,
    theme,
  });

  useRemoteWorkspaceTabLifecycle({
    enabled: !remoteBrowserNavigationScope,
    tabs,
    activeWorkspaceTab,
    platform,
    onRemoteWorkspaceTabsClosed: handleRemoteWorkspaceTabsClosed,
  });

  useEffect(() => {
    if (
      shouldBlockRootRender({
        isResolvingStartupAuthState,
        isResolvingProviderStartupState,
        isRestoring,
        isBootstrappingInitialWorkspace,
      }) ||
      isStartupProviderLoginEntryOpen ||
      workspaceShellPath ||
      isSettingsTabActive ||
      !allowOpenWorkspace ||
      didRequestFallbackWorkspaceRef.current
    ) {
      return;
    }

    didRequestFallbackWorkspaceRef.current = true;
    setIsCreatingFallbackWorkspace(true);
    // 以前 tab store 的默认空态会把 Root 带到打开工作区中间页。
    // 删除整页流程后，启动恢复为空或入口没有传 initialWorkspacePath 时必须在 Root
    // 兜底落到默认 workspace，避免用户先看到一张“打开工作区”中间页或空白页。
    // 这里不能用当前 effect 的 cleanup 作为异步取消标记：setIsCreatingFallbackWorkspace
    // 或 addTab 后的 workspaceShellPath 变化都会让 React 先跑 cleanup，若因此跳过 finally，
    // 启动 loading gate 会永远保持 true。
    services.fileService
      .ensureConversationWorkspace()
      .then((result) => {
        // 启动兜底创建目录可能早于会话恢复发起、晚于恢复完成返回。
        // 返回后必须按 tab store 最新 active workspace 再判一次，避免迟到的默认项目抢走上次恢复的 tab。
        if (
          !shouldOpenFallbackWorkspaceAfterCreate({
            isMounted: rootInnerMountedRef.current,
            activeWorkspacePath: tabStoreApi.getState().activeWorkspacePath,
          })
        ) {
          return;
        }
        handleSelectConversationWorkspace(result.path);
      })
      .catch((error) => {
        if (!rootInnerMountedRef.current) {
          return;
        }
        logger.error("[Root] 启动兜底创建默认 workspace 失败", { error });
        setWorkspaceActionError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (rootInnerMountedRef.current) {
          setIsCreatingFallbackWorkspace(false);
        }
      });
  }, [
    allowOpenWorkspace,
    handleSelectConversationWorkspace,
    isBootstrappingInitialWorkspace,
    isResolvingProviderStartupState,
    isResolvingStartupAuthState,
    isRestoring,
    isSettingsTabActive,
    isStartupProviderLoginEntryOpen,
    services.fileService,
    setWorkspaceActionError,
    tabStoreApi,
    workspaceShellPath,
  ]);

  useEffect(() => {
    if (!workspaceShellPath) {
      return;
    }

    logger.info(
      `[Root] settings view ${isSettingsTabActive ? "open" : "closed"} workspace=${workspaceShellPath}`,
    );
  }, [isSettingsTabActive, workspaceShellPath]);

  useEffect(() => {
    if (!loginEntryRequest) {
      return;
    }
    // 登录入口已从模态弹窗收敛为 WelcomeScreen。
    // provider 连接请求仍要先退出首次启动引导语义，避免连接完成后误创建默认 workspace。
    setWelcomeScreenOpenReason("provider-request");
  }, [loginEntryRequest]);

  const handleOpenLoginEntry = () => {
    setWelcomeScreenOpenReason("manual-login");
  };
  const handleWelcomeScreenComplete = useCallback(
    async (reason: LoginCompleteReason) => {
      browserNavigation.enter();
      if (reason === "cancel") {
        // 欢迎页空闲态的取消以前只取消 OAuth 等待，实际没有等待时入口无法关闭。
        // 取消不执行跳过保存，也不创建欢迎页专属的默认 workspace。
        setWelcomeScreenOpenReason(null);
        return;
      }
      await refreshAppSettings();
      if (
        welcomeScreenOpenReason !== "startup-provider-required" ||
        workspaceShellPath ||
        !allowOpenWorkspace
      ) {
        setWelcomeScreenOpenReason(null);
        return;
      }

      try {
        await handleEnsureConversationWorkspace();
      } catch (error) {
        logger.error("[Root] 登录后创建默认 workspace 失败", {
          error,
          reason,
        });
      } finally {
        setWelcomeScreenOpenReason(null);
      }
    },
    [
      allowOpenWorkspace,
      browserNavigation.enter,
      handleEnsureConversationWorkspace,
      refreshAppSettings,
      welcomeScreenOpenReason,
      workspaceShellPath,
    ],
  );
  const handleRemoteConnectionDialogOpenChange = useCallback((open: boolean) => {
    setRemoteConnectionDialogOpen(open);
  }, []);
  useEffect(() => {
    // 收起仍属于同一连接流程，必须保留设备保存意图；流程真正结束后才清理临时凭据。
    if (!remoteConnectionDialogOpen && !remoteConnectionInProgress)
      setRemoteConnectionOpenPreference(null);
  }, [remoteConnectionDialogOpen, remoteConnectionInProgress]);

  const remoteConnectionDialog = allowRemoteWorkspace ? (
    <SSHDialog
      onConnect={(target, requestId) => {
        const deviceId = remoteConnectionOpenPreference?.deviceIntent?.deviceId;
        if (deviceId && requestId) remoteDevices.beginConnectionAttempt(deviceId, requestId);
        return handleConnectRemote(target, requestId);
      }}
      onSelectProject={handleSelectRemoteProject}
      onCancelSession={handleCancelRemoteProject}
      onDeviceConnected={
        remoteConnectionOpenPreference?.deviceIntent
          ? (sessionId, target) =>
              remoteDevices.saveConnected(
                sessionId,
                target,
                remoteConnectionOpenPreference.deviceIntent!,
              )
          : undefined
      }
      localWorkspacePath={localWorkspacePathForRemoteConnection}
      isWindowsDesktop={isWindowsDesktop}
      remoteWorkspaceSessions={remoteWorkspaceSessions}
      open={remoteConnectionDialogOpen}
      onOpenChange={handleRemoteConnectionDialogOpenChange}
      onFlowActiveChange={setRemoteConnectionInProgress}
      onFlowRequestIdChange={setRemoteConnectionRequestId}
      preferredKind={remoteConnectionOpenPreference?.preferredKind}
      preferredWslDistro={remoteConnectionOpenPreference?.preferredWslDistro}
      preferredTarget={remoteConnectionOpenPreference?.preferredTarget}
      connectOnOpen={remoteConnectionOpenPreference?.connectOnOpen}
      hideTriggerWhenClosed
    />
  ) : null;
  const directoryBrowserDialog = directoryBrowserOpen ? (
    <ScopedErrorBoundary
      scope="directory-browser"
      resetKeys={["directory-browser"]}
      variant="silent"
    >
      <DirectoryBrowser
        services={services}
        onCancel={() => setDirectoryBrowserOpen(false)}
        onSelect={(path) => {
          setDirectoryBrowserOpen(false);
          void handleSelectProject(path);
        }}
      />
    </ScopedErrorBoundary>
  ) : null;

  useEffect(() => {
    const wasInProgress = previousRemoteConnectionInProgressRef.current;
    if (!wasInProgress && remoteConnectionInProgress) {
      resetRemoteConnectionLogs();
    }
    previousRemoteConnectionInProgressRef.current = remoteConnectionInProgress;
  }, [remoteConnectionInProgress, resetRemoteConnectionLogs]);

  const settingsLayerProps = {
    remoteDevices: allowRemoteWorkspace ? remoteDevices : undefined,
    isDesktop,
    isMacDesktop,
    isWindowsDesktop,
    captionWorkspacePath: activeWorkspacePath,
    onBack: activeWorkspacePath ? handleBackFromSettings : undefined,
    onCreateTask: handleCreateTask,
    allowOpenWorkspace,
    onLogin: !user ? handleOpenLoginEntry : undefined,
    onLogout: user ? handleLogout : undefined,
    user,
  };

  if (isStartupRenderBlocked) {
    const loadingLabel = intl.formatMessage({ id: "common.loading" });
    return (
      <RootShell>
        {rootModelSelectionErrorNode}
        {remoteConnectionDialog}
        {directoryBrowserDialog}
        {/* 复用 HTML 启动画面，恢复 tab 期间继续通过 aria-label 提供加载提示。 */}
        <RootStartupLoading label={loadingLabel} />
      </RootShell>
    );
  }

  if (welcomeScreenOpenReason) {
    return (
      <RootShell>
        {rootModelSelectionErrorNode}
        {remoteConnectionDialog}
        {directoryBrowserDialog}
        <WelcomeScreen
          startupWelcome={isDesktop && isStartupProviderLoginEntryOpen}
          onComplete={handleWelcomeScreenComplete}
        />
      </RootShell>
    );
  }

  if (
    !workspaceShellPath &&
    !isDesktop &&
    initialWorkspaceAbsPath &&
    initialWorkspaceLoadingFallback
  ) {
    // 非桌面入口延续启动画面，等待 effect 注入初始 workspace tab。
    return (
      <RootShell>
        {rootModelSelectionErrorNode}
        {initialWorkspaceLoadingFallback}
        {directoryBrowserDialog}
      </RootShell>
    );
  }

  // 手机/Web 在鉴权和会话恢复期间也保留启动画面，避免渲染空窗口。
  const webStartupFallbackVisible = shouldRenderWebStartupFallback({
    isDesktop,
    hasWorkspaceShell: Boolean(workspaceShellPath),
    isSettingsTabActive,
  });
  const webStartupFallbackNode = webStartupFallbackVisible ? (
    <RootStartupLoading label={intl.formatMessage({ id: "common.loading" })} />
  ) : null;
  const createMixedProject: typeof handleCreateLocalProject = async (request) => {
    await handleCreateLocalProject(request);
    if (!request.workspaceIdentity) return;
    // 修复依据：新建远端组合项目后解析真实 projectId 并透传给选目录流程，避免落回基础项目上下文。
    const created = resolveCreatedRemoteProjectTarget(await services.settingService.get(), request);
    const snapshot = created.profile.target;
    const target = targetFromDeviceSnapshot(snapshot, {
      password:
        snapshot.kind === "ssh" && snapshot.passwordCredentialKey
          ? await services.credentialService.load(snapshot.passwordCredentialKey)
          : null,
      privateKeyPassphrase:
        snapshot.kind === "ssh" && snapshot.privateKeyPassphraseCredentialKey
          ? await services.credentialService.load(snapshot.privateKeyPassphraseCredentialKey)
          : null,
    });
    const sessionId = await handleConnectRemote(target);
    try {
      await handleSelectRemoteProject(
        sessionId,
        created.primaryFolderPath,
        undefined,
        created.localProjectId,
      );
    } catch (error) {
      await handleCancelRemoteProject(sessionId);
      throw error;
    }
  };
  const onCreateProject = allowOpenWorkspace && supportsSettings ? createMixedProject : undefined;
  return (
    <RemoteProjectDevicesProvider
      value={{
        model: remoteDevices,
        suspended: isSettingsTabActive || remoteConnectionDialogOpen,
        suspendedWithinSettings: remoteConnectionDialogOpen,
        reconnectWorkspace:
          allowRemoteWorkspace || remoteBrowserNavigationScope
            ? windowWorkspaceReconnect.reconnect
            : undefined,
        forgetCommittedWorkspaceHistory:
          isDesktop && !remoteBrowserNavigationScope
            ? (key) => handleRemoteWorkspaceTabsClosed([key], { historyAlreadyCommitted: true })
            : undefined,
        manage: () => {
          setPendingSettingsSection("remoteDevices");
          tabStoreApi.getState().openSettingsTab();
        },
      }}
    >
      <RootShell sidebarDesktop={Boolean(isDesktop || isMacDesktop || isWindowsDesktop)}>
        {/* 无工作区的设置页也能提建议。窗口只挂一个反馈中心，固定使用基础服务，不随 SSH 切换。 */}
        <FeedbackHost feedbackService={services.feedbackService} platform={platform} />
        {rootModelSelectionErrorNode}
        {remoteConnectionDialog}
        {directoryBrowserDialog}
        <OccupationOnboarding
          showWindowControls={Boolean(isWindowsDesktop || (isDesktop && !isMacDesktop))}
          // Web 兜底 loading 也要在 onboarding 状态加载期间可见,否则 children 被隐藏、整页仍为空壳。
          showChildrenWhileLoading={
            !workspaceShellPath && (isSettingsTabActive || webStartupFallbackVisible)
          }
          isMacDesktop={isMacDesktop}
          isWindowsDesktop={isWindowsDesktop}
        >
          {!workspaceShellPath ? (
            isSettingsTabActive ? (
              <ScopedErrorBoundary
                scope="settings-page"
                resetKeys={["settings-root"]}
                variant="panel"
                className="h-full"
              >
                <SettingsPage {...settingsLayerProps} onCreateProject={onCreateProject} />
              </ScopedErrorBoundary>
            ) : (
              webStartupFallbackNode
            )
          ) : (
            <RootWorkspaceContent
              remoteDevices={allowRemoteWorkspace ? remoteDevices : undefined}
              workspaceScopedServices={workspaceScopedServices}
              workspaceShellPath={workspaceShellPath}
              workspaceIdentity={workspaceShellIdentity}
              workspaceRemoteSessionId={effectiveWorkspaceRemoteSessionId}
              activeWorkspacePath={activeWorkspacePath}
              isSettingsTabActive={isSettingsTabActive}
              handleConnectRemote={handleConnectRemote}
              onPrepareProjectWorkspace={prepareProjectWorkspace}
              handleSelectRemoteProject={handleSelectRemoteProject}
              handleCancelRemoteProject={handleCancelRemoteProject}
              handleReconnectRemoteWorkspace={windowWorkspaceReconnect.reconnect}
              handleCreateTask={handleCreateTask}
              handleCreateConversationTask={handleCreateConversationTask}
              handleResolveConversationWorkspace={handleResolveConversationWorkspace}
              handleOpenWorkspace={handleOpenWorkspace}
              handleCreateLocalProject={createMixedProject}
              handleRemoveLocalProject={handleRemoveLocalProject}
              handleRemoveRemoteProject={
                remoteBrowserNavigationScope ? undefined : handleRemoveRemoteProject
              }
              localProjects={
                appSettings?.projectDefinitions?.projects ?? appSettings?.localProjects ?? []
              }
              handleOpenRemoteWorkspace={
                allowRemoteWorkspace ? handleOpenRemoteConnection : undefined
              }
              handleCreateScratchWorkspace={handleCreateScratchWorkspace}
              remoteConnectionInProgress={remoteConnectionInProgress}
              remoteWorkspaceSessions={remoteWorkspaceSessions}
              allowRemoteWorkspace={allowRemoteWorkspace}
              handleBackFromSettings={handleBackFromSettings}
              handleLogout={user ? handleLogout : undefined}
              onLogin={!user ? handleOpenLoginEntry : undefined}
              user={user}
              reconnectingRemoteWorkspaceKeys={workspaceReconnectPendingKeys}
              remoteWorkspaceErrorByWorkspaceKey={workspaceReconnectErrors}
              reconnectingRemoteWorkspaceLogsByWorkspaceKey={
                reconnectingRemoteWorkspaceLogsByWorkspaceKey
              }
              remoteConnectionLogs={remoteConnectionLogs}
              allowOpenWorkspace={allowOpenWorkspace}
              isDesktop={isDesktop}
              isMacDesktop={isMacDesktop}
              isWindowsDesktop={isWindowsDesktop}
              supportsEmbeddedBrowser={supportsEmbeddedBrowser}
            />
          )}
          <ScopedErrorBoundary
            scope="onboarding-dialog"
            resetKeys={[workspaceShellIdentity?.trim() || workspaceShellPath]}
            variant="silent"
          >
            <OnboardingDialog
              workspacePath={workspaceShellPath || undefined}
              workspaceIdentity={workspaceShellIdentity}
              isDesktop={isDesktop}
            />
          </ScopedErrorBoundary>
          <GitBackupWelcomeDialog
            workspacePath={workspaceShellPath}
            workspaceIdentity={workspaceShellIdentity}
            remoteSessionId={effectiveWorkspaceRemoteSessionId}
            remoteTarget={workspaceShellRemoteTarget}
            allowLegacyMigration
            onOpenSettings={handleOpenGitBackupSettings}
          />
        </OccupationOnboarding>
      </RootShell>
    </RemoteProjectDevicesProvider>
  );
}
