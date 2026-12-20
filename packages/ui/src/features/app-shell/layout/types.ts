import type { OpenGitReview } from "@/features/conversation/timeline/gitTurnReview.js";
import type { RefObject } from "react";
import type {
  LCodeProvider,
  SessionCreateSource,
  LCodeTaskRuntimeStatus,
  LCodeTaskMeta,
  GitChangeSourceId,
  DesktopWindowChromeState,
  IPlatformService,
  RemoteTarget,
  RemoteWorkspaceSessionEntry,
  UpdateStatePayload,
  UserInfo,
} from "@lcode/shared";
import type { IFeedbackService, IServiceAccessor } from "@lcode/services";
import type {
  BrowserNavigationRequest,
  RecentClosedSidePaneTab,
} from "@/features/app-shell/hooks/useAppPanels.js";
import type { CodeViewerSource } from "@/features/preview/model/codeViewer.js";
import type { AssistantPreviewCardsAutoOpenRequest } from "@/features/conversation/model/assistantPreviewCards.js";
import type {
  BrowserSidePaneMetadata,
  OpenScopedSubagentSideTabRequest,
  OpenBackgroundBashSideTabRequest,
  OpenSelectionSideChatRequest,
  OpenScopedPlanDetailSideTabRequest,
  OpenScopedWorkflowRunSideTabRequest,
  OpenScopedWorkflowActorSessionSideTabRequest,
  OpenScopedWorkflowArtifactSideTabRequest,
  OpenScopedWorkflowWorkspaceSideTabRequest,
  WorkspaceSidePaneState,
} from "@/features/app-shell/model/workspaceSidePane.js";
import type { TreemappingSidePaneTab } from "@/features/app-shell/model/workspaceSidePane.js";
import type { WorkspaceLCodeUIState } from "@/features/conversation/store/lcodeSessionStore.js";
import type { RemoteConnectionLogEntry } from "@/features/remote-connection/hooks/useRemoteConnectionLogs.js";
import type { Theme } from "@/styles/useTheme.js";
import type {
  ChatSearchResultHighlightRequest,
  ChatViewSummaryPanelVariant,
  ConversationFindMatchState,
} from "@/features/conversation/timeline/legacyChatViewTypes.js";
import type {
  ComposerMentionPrefill,
  GroupedDraftTaskPlacement,
} from "@/features/conversation/store/lcodeSessionStoreTypes.js";
import type { TaskFindDialogProps } from "@/features/command-center/find/TaskFindDialog.js";
import type {
  AutomationsNavigationTab,
  OpenAutomationsMain,
} from "@/features/sidebar/model/taskNavigationHistory.js";

export interface WorkspaceShellLCodeState {
  activeTaskId: WorkspaceLCodeUIState["activeTaskId"];
  draftFocusVersion: WorkspaceLCodeUIState["draftFocusVersion"];
  modelSwitchPending: WorkspaceLCodeUIState["modelSwitchPending"];
  modelSwitchStage: WorkspaceLCodeUIState["modelSwitchStage"];
  selectedProvider: WorkspaceLCodeUIState["selectedProvider"];
  optimisticTaskListByTaskId: WorkspaceLCodeUIState["optimisticTaskListByTaskId"];
  workspaceInit: WorkspaceLCodeUIState["workspaceInit"];
  taskStatus: LCodeTaskRuntimeStatus;
  taskError: string | null;
}

export interface CreateTaskOptions {
  /** 异步预填只能提交到解析 Skill 时的同一新任务目标。 */
  expectedWorkspaceKey?: string;
  provider?: LCodeProvider;
  groupedDraftPlacement?: GroupedDraftTaskPlacement;
  createSource?: SessionCreateSource;
  /** 新草稿输入框预填文本；只写草稿，不自动发送。 */
  initialPrompt?: string;
  /** 与 initialPrompt canonical 前缀对应的结构化 mention；仅用于编辑器展示。 */
  initialPromptMention?: ComposerMentionPrefill;
  /** 新任务落在哪个 workspace；缺省取活动 workspace。 */
  targetWorkspace?: { workspacePath: string; workspaceIdentity?: string; localProjectId?: string };
  /** 原项目内的新空白会话复用已有 checkout；不继承会话历史。 */
  worktree?: { bindingId: string; bindingOwnerTaskId?: string; label: string };
  newWorktree?: boolean;
  executionSetId?: string;
}

export type CreateTaskRequest = LCodeProvider | CreateTaskOptions;

export type SelectSidebarTask = (
  workspacePath: string,
  taskId: string,
  workspaceIdentity?: string,
  remoteSessionId?: string,
  expectedUnreadAt?: number,
  localProjectId?: string,
) => void;

export interface AppProps {
  services: IServiceAccessor;
  baseFeedbackService: IFeedbackService;
  onPrepareProjectWorkspace?: (
    target: import("@/features/sidebar/hooks/useProjectWorkspacePreparation.js").ProjectWorkspaceTarget,
  ) => Promise<void>;
  onConnectRemote: (options: RemoteTarget, requestId?: string) => Promise<string>;
  onSelectRemoteProject: (
    sessionId: string,
    path: string,
    localWorkspacePath?: string,
  ) => Promise<void>;
  onCancelRemoteProject: (sessionId: string) => Promise<void>;
  onReconnectRemoteWorkspace: import("@/features/remote-connection/hooks/windowWorkspaceReconnect.js").DesktopWorkspaceReconnect;
  onLogout?: () => void;
  onLogin?: () => void;
  user?: UserInfo | null;
  reconnectingRemoteWorkspaceKeys: string[];
  remoteWorkspaceErrorByWorkspaceKey: Record<string, string>;
  reconnectingRemoteWorkspaceLogsByWorkspaceKey?: Record<string, RemoteConnectionLogEntry[]>;
  remoteConnectionLogs?: RemoteConnectionLogEntry[];
  onCreateTask: (request?: CreateTaskRequest) => void;
  onCreateConversationTask?: () => void;
  onResolveConversationWorkspace?: () => Promise<string>;
  onOpenWorkspace: () => void;
  onCreateLocalProject: (
    request: import("@lcode/shared").LocalProjectCreateRequest,
  ) => Promise<void>;
  onRemoveLocalProject?: (
    request: import("@lcode/shared").LocalProjectRemoveRequest,
  ) => Promise<void>;
  onRemoveRemoteProject?: (workspaceKey: string) => Promise<void>;
  localProjects: import("@lcode/shared").LocalProject[];
  onOpenRemoteWorkspace?: () => void;
  onCreateScratchWorkspace: (name: string) => Promise<string | null>;
  remoteConnectionInProgress?: boolean;
  onReturnToWorkspace?: () => void;
  allowOpenWorkspace?: boolean;
  allowRemoteWorkspace?: boolean;
  remoteWorkspaceSessions?: RemoteWorkspaceSessionEntry[];
  workspaceAbsPath: string;
  workspaceRemoteSessionId?: string;
  workspaceIdentity?: string;
  isWorkspaceVisible?: boolean;
  isDesktop?: boolean;
  isMacDesktop?: boolean;
  isWindowsDesktop?: boolean;
  supportsEmbeddedBrowser?: boolean;
}

interface GitChangeSummary {
  added: number;
  removed: number;
}

export type WorkspaceMainView = "chat" | "automations" | "plugin-store" | "team-chat";

export interface WorkspaceShellLayoutProps extends Omit<AppProps, "baseFeedbackService"> {
  executionWorkspace?: import("@lcode/shared").LCodeWorkspaceRef | null;
  executionBinding?: import("@lcode/services").WorktreeBinding;
  sessionPreview?: import("@/features/worktree/hooks/useActiveExecutionWorkspace.js").ExecutionWorkspaceView["preview"];
  executionPending?: boolean;
  executionError?: string;
  handleRetryExecution?: () => void;
  isNarrowWebLayout: boolean;
  workspaceReadOnlyReason?: string;
  workspaceMainView: WorkspaceMainView;
  pluginStoreOpenVersion: number;
  openAutomationId: string | null;
  openAutomationTab: AutomationsNavigationTab | null;
  openTeamRoomId: string | null;
  onActiveTeamRoomIdChange: (roomId: string | null) => void;
  onWorkspaceMainViewChange: (view: WorkspaceMainView) => void;
  onOpenAutomationConsumed: () => void;
  handleOpenAutomations: OpenAutomationsMain;
  handleOpenPluginStore: () => void;
  handleOpenTeamChat: (roomId?: string) => void;
  handleManageInstalledPlugins: () => void;
  workspaceShellLCodeState: WorkspaceShellLCodeState;
  theme: Theme;
  isMacFullscreen: boolean;
  desktopWindowChromeState: DesktopWindowChromeState | null;
  macWindowControlsLeftPaddingPx: number;
  windowsWindowControlsRightPaddingPx: number;
  updateReadyVersion: string | null;
  updateState: UpdateStatePayload | null;
  sidebarContainerRef: RefObject<HTMLElement | null>;
  toggleSidebarShortcutLabel: string;
  newTaskShortcutLabel: string;
  goBackShortcutLabel: string;
  goForwardShortcutLabel: string;
  toggleSidePaneShortcutLabel: string;
  canGoBack: boolean;
  canGoForward: boolean;
  canTaskNavBack: boolean;
  canTaskNavForward: boolean;
  isTerminalOpen: boolean;
  isSidebarVisible: boolean;
  isBrowserOpen: boolean;
  supportsEmbeddedBrowser: boolean;
  isGitOpen: boolean;
  isSidePaneOpen: boolean;
  summaryPanelVariantOverride: ChatViewSummaryPanelVariant | null;
  onSummaryPanelVariantOverrideChange: (variant: ChatViewSummaryPanelVariant | null) => void;
  sidePaneState: WorkspaceSidePaneState | null;
  recentClosedSidePaneTabs: RecentClosedSidePaneTab[];
  shellPanelIds: string[];
  projectName: string;
  workspaceTabs: Array<{
    workspacePath: string;
    label: string;
    remoteSessionId?: string;
    remoteTarget?: import("@lcode/shared").RemoteTarget;
    workspaceIdentity?: string;
    workspacePurpose?: import("@lcode/shared").WorkspacePurpose;
    localProjectId?: string;
    localWorkspacePath?: string;
    availability?: import("@/features/app-shell/store/tabStore.js").WorkspaceAvailability;
  }>;
  activeTaskId: string | null;
  /** 右侧栏按对话隔离的归属 id：草稿态 = draftSessionId，正式态 = activeTaskId（两者同值衔接）。 */
  sidePaneOwnerId: string | null;
  activeTraceId: string | null;
  activeSessionId: string | null;
  activeTaskProvider: LCodeProvider | null;
  resolvedActiveTaskMeta?: LCodeTaskMeta | null;
  activeTaskTitle: string;
  activeTaskChangeSummary: ReturnType<
    typeof import("@/features/conversation/model/taskChangeSummary.js").getTaskChangeSummary
  >;
  gitWorktreeReviewSourceId: GitChangeSourceId | null;
  gitWorktreeChangeSummary: GitChangeSummary;
  activeGitSourceId: GitChangeSourceId;
  gitState: ReturnType<typeof import("@/features/git/hooks/useGitRepository.js").useGitRepository>;
  browserNavigationRequest: BrowserNavigationRequest | null;
  browserRestoreUrls: Record<string, string>;
  taskNativeSessionLogFile: ReturnType<
    typeof import("@/features/sidebar/hooks/useTaskNativeSessionLogFile.js").useTaskNativeSessionLogFile
  >;
  taskSessionFile: ReturnType<
    typeof import("@/features/sidebar/hooks/useTaskSessionFilePath.js").useTaskSessionFilePath
  >;
  testMessages:
    | import("@/features/conversation/model/taskChatMessageTypes.js").TaskChatMessage[]
    | null;
  conversationFindActiveIndex: number;
  conversationFindNavigationRequestId: number;
  conversationFindQuery: string;
  onConversationFindMatchStateChange: (state: ConversationFindMatchState) => void;
  searchResultHighlightRequest?: ChatSearchResultHighlightRequest | null;
  onSearchResultHighlightDone?: (requestId: number) => void;
  fileChangeFindActiveIndex: number;
  fileChangeFindNavigationRequestId: number;
  fileChangeFindQuery: string;
  onFileChangeFindMatchCountChange: (count: number) => void;
  platform: IPlatformService;
  reloadSessionDisabled: boolean;
  reloadSessionPending: boolean;
  handleReloadSession: (options?: {
    resumeTaskId?: string | null;
    provider?: LCodeProvider | null;
  }) => Promise<void>;
  handleSelectTask: (
    targetWorkspacePath: string,
    taskId: string,
    targetWorkspaceIdentity?: string,
    expectedUnreadAt?: number,
    localProjectId?: string,
  ) => void;
  handleTaskNavBack: () => void;
  handleTaskNavForward: () => void;
  handleStartDraftInWorkspace: (
    targetWorkspacePath: string,
    targetWorkspaceIdentity?: string,
    targetWorkspacePurpose?: import("@lcode/shared").WorkspacePurpose,
    createSource?: SessionCreateSource,
    localProjectId?: string,
  ) => void;
  handleOpenCommandCenter: () => void;
  handleRefreshGit: () => void;
  handleBrowserUrlChange: (tabId: string, url: string) => void;
  handleBrowserPageMetadataChange: (tabId: string, metadata: BrowserSidePaneMetadata) => void;
  handleOpenSidebar: () => void;
  handleCloseSidebar: () => void;
  handleToggleSidebar: () => void;
  handleCloseSidePane: () => void;
  handleToggleTerminal: () => void;
  handleToggleBrowser: () => void;
  handleOpenBrowserTab: () => void;
  handleOpenTreemapping: (source?: TreemappingSidePaneTab["source"]) => void;
  handleOpenWhiteboard: () => void;
  handleOpenDeveloperTools: () => void;
  handleOpenTerminalTab: () => void;
  handleToggleGit: () => void;
  handleOpenGitReview: OpenGitReview;
  handleToggleSidePane: () => void;
  handleOpenBrowserUrl: (url: string) => void;
  handleOpenCodeViewer: (source: CodeViewerSource) => void;
  handleOpenSessionFilePreview?: (source: CodeViewerSource) => void;
  handleAutoOpenAssistantPptx: (request: AssistantPreviewCardsAutoOpenRequest) => void;
  handleOpenBackgroundBash: (request: OpenBackgroundBashSideTabRequest) => void;
  handleOpenSubagentSession: (request: OpenScopedSubagentSideTabRequest) => void;
  handleOpenSubagentDirectory: (
    request: import("@/features/app-shell/model/workspaceSidePane.js").OpenScopedSubagentDirectorySideTabRequest,
  ) => void;
  handleSyncSubagentSessionTabs: (
    request: import("@/features/app-shell/model/workspaceSidePane.js").SyncSubagentSessionTabsRequest,
  ) => void;
  handleOpenSelectionSideChat: (request: OpenSelectionSideChatRequest) => void;
  handleOpenPlanDetail: (request: OpenScopedPlanDetailSideTabRequest) => void;
  handleOpenWorkflowRun: (request: OpenScopedWorkflowRunSideTabRequest) => void;
  handleOpenWorkflowRunDirectory: (
    request: import("@/features/app-shell/model/workspaceSidePane.js").OpenScopedWorkflowRunDirectorySideTabRequest,
  ) => void;
  handleOpenWorkflowActorSession: (request: OpenScopedWorkflowActorSessionSideTabRequest) => void;
  handleOpenWorkflowWorkspace: (request: OpenScopedWorkflowWorkspaceSideTabRequest) => void;
  handleOpenWorkflowArtifact: (request: OpenScopedWorkflowArtifactSideTabRequest) => void;
  handleCloseCodeViewer: () => void;
  handleCloseGit: () => void;
  handleActivateSidePaneTab: (tabId: string) => void;
  handleReorderSidePaneTab: (activeTabId: string, overTabId: string) => void;
  handleCloseSidePaneTab: (tabId: string) => void | Promise<boolean>;
  handleSelectGitTabView?: (
    tabId: string,
    view: import("@/features/git/store/commitReviewNavigationStore.js").GitWorkbenchView,
  ) => void;
  getSidePaneTab?: (
    workspaceKey: string,
    tabId: string,
  ) => import("@/features/app-shell/model/workspaceSidePane.js").WorkspaceSidePaneTab | undefined;
  handleCloseOtherSidePaneTabs: (tabId: string) => void;
  handleCloseAllSidePaneTabs: () => void;
  handleReopenClosedSidePaneTab: (tabId: string) => void;
  handleBrowserNavigationRequestHandled: (requestId: string) => void;
  setIsTerminalOpen: (open: boolean) => void;
  setGitSelectedSourceId: (value: GitChangeSourceId) => void;
  taskFindDialogProps: TaskFindDialogProps;
}
