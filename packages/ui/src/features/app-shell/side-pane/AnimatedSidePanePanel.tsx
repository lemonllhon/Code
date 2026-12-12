import { SidePaneToolNavigation } from "./SidePaneToolNavigation.js";
import { SidePaneGitState } from "./SidePaneGitState.js";
/* eslint-disable max-lines -- Side pane 当前集中承载 tabs、browser/git/code-viewer 内容；完整拆分需按 pane 功能边界继续推进。 */
import { useSidePaneToolWindows } from "@/features/app-shell/hooks/useSidePaneToolWindows.js";
import { SidePaneTabSurface } from "./SidePaneTabSurface.js";
import {
  commitReviewNavigationKey,
  useCommitReviewNavigationStore,
} from "@/features/git/store/commitReviewNavigationStore.js";
import {
  sidePaneToolWindowKey,
  toolWindowWorkspaceKey,
  type SidePaneToolWindowOwner,
} from "@/features/app-shell/model/sidePaneToolWindow.js";
import { cloneElement, type ReactElement } from "react";
import { ExternalLinkIcon } from "lucide-react";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { WorkspacePanelDrawer } from "@/features/app-shell/layout/WorkspacePanelDrawer.js";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import type { IServiceAccessor } from "@lcode/services";
import {
  closestCenter,
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { horizontalListSortingStrategy, SortableContext } from "@dnd-kit/sortable";
import type { BrowserViewScreenshotSurfacePreparePayload, GitChangeSourceId } from "@lcode/shared";
import { resolveSessionPreviewPath } from "@/features/preview/model/sessionPreviewPath.js";
import { PreviewPane } from "@/features/preview/PreviewPane.js";
import { SidePaneTerminalPane } from "@/features/terminal/SidePaneTerminalPane.js";
import type { TerminalExecutionScope } from "@/features/terminal/hooks/useTerminalService.js";
import { useIsOfficeMode } from "@/shared/hooks/useInterfaceMode.js";
import { WorkspaceSidePaneToggleButton } from "@/features/app-shell/header/WorkspaceSidePaneToggleButton.js";
import { DesktopWindowControls } from "@/features/app-shell/window-chrome/DesktopWindowControls.js";
import { BrowserUseSidePaneContent } from "@/features/browser-use/BrowserUseSidePaneContent.js";
import { findScreenshotSurfaceTabForRender } from "@/features/browser-use/useBrowserScreenshotSurfaceRequest.js";
import { HumanBrowserView } from "@/features/browser-use/HumanBrowserView.js";
import { ScopedErrorBoundary } from "@/shared/components/ErrorBoundary.js";
import { GitPane } from "@/features/git/pane/GitPane.js";
import { GitReviewSidePane } from "./GitReviewSidePane.js";
import { SelectionSideChatPendingPane } from "./SelectionSideChatPendingPane.js";
import { TreemappingPane } from "@/features/preview/TreemappingPane.js";
import { WhiteboardPane } from "@/features/preview/WhiteboardPane.js";
import { ModelTrajectoryPane } from "@/features/tool-calls/trajectory/ModelTrajectoryPane.js";
import { DeveloperToolsPane } from "@/features/preview/DeveloperToolsPane.js";
import { cn } from "@/shared/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { Spinner } from "@/components/ui/spinner.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { ResizableHandle, ResizablePanel } from "@/components/ui/resizable.js";
import { Tabs, TabsContent, TabsList } from "@/components/ui/tabs.js";
import { SidePaneTabOverview } from "./SidePaneTabOverview.js";
import { SubagentSessionSidePane } from "./SubagentSessionSidePane.js";
import { SubagentDirectorySidePane } from "./SubagentDirectorySidePane.js";
import { SelectionSideChatPane } from "./SelectionSideChatPane.js";
import { BackgroundBashOutputSidePane } from "./BackgroundBashOutputSidePane.js";
import { PlanDetailSidePane } from "./PlanDetailSidePane.js";
import { WorkflowRunSidePane } from "@/features/workflow/run-pane/WorkflowRunSidePane.js";
import { WorkflowRunDirectorySidePane } from "@/features/workflow/run-pane/WorkflowRunDirectorySidePane.js";
import { WorkflowActorSessionSidePane } from "@/features/workflow/run-pane/WorkflowActorSessionSidePane.js";
import { WorkflowWorkspaceSidePane } from "@/features/workflow/run-pane/WorkflowWorkspaceSidePane.js";
import { WorkflowArtifactSidePane } from "@/features/workflow/run-pane/WorkflowArtifactSidePane.js";
import {
  getSidePaneTabTitle,
  SidePaneTabDragOverlay,
  SortableSidePaneTabTrigger,
} from "./SidePaneTabTrigger.js";
import { resolveSidePaneTabsOverflow, SIDE_PANE_DEFAULT_EXPANDED_RATIO } from "./sidePaneLayout.js";
import {
  resolveAnimatedSidePanePanelLayout,
  resolveOpenTabLauncherItemIds,
  shouldOfferSelectionSideConversation,
  shouldRenderPreviewPaneHeavyContent,
  type OpenTabLauncherItemId,
} from "./animatedSidePanePanelModel.js";
import type {
  BrowserNavigationRequest,
  RecentClosedSidePaneTab,
} from "@/features/app-shell/hooks/useAppPanels.js";
import { useDeveloperToolsVisibility } from "@/features/preview/hooks/useDeveloperToolsVisibility.js";
import { usePlatform } from "@/shared/hooks/usePlatform.js";
import { logger } from "@/shared/lib/logger.js";
import { formatTaskRelativeTime } from "@/features/sidebar/model/taskListItemPresentation.js";
import {
  shouldMountSidePaneContent,
  shouldMountBrowserTabGuest,
  type BrowserSidePaneTab,
  type BrowserUseSidePaneTab,
  type BrowserSidePaneMetadata,
  type OpenScopedSubagentSideTabRequest,
  type OpenScopedWorkflowActorSessionSideTabRequest,
  type OpenScopedWorkflowWorkspaceSideTabRequest,
  type OpenScopedWorkflowArtifactSideTabRequest,
  type OpenScopedWorkflowRunSideTabRequest,
  type OpenBackgroundBashSideTabRequest,
  type WorkspaceSidePaneState,
  type WorkspaceSidePaneTab,
} from "@/features/app-shell/model/workspaceSidePane.js";
import { inferMediaPreview, type CodeViewerSource } from "@/features/preview/model/codeViewer.js";
import type { MessageFileLinkTarget } from "@/features/conversation/markdown-elements/message.js";
import { getVisibleSidePaneTabs } from "@/features/app-shell/model/workspaceSidePane.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  BugIcon,
  FileDiffIcon,
  GlobeIcon,
  MessageSquareTextIcon,
  PlusIcon,
  SquareTerminalIcon,
  type LucideIcon,
} from "lucide-react";

const SIDE_PANE_CONTENT_WIDTH_LOCK_DURATION_MS = 200;
const PREVIEW_PANE_RESIZE_SETTLE_DELAY_MS = 220;
type TabsScrollMaskEdges = {
  left: boolean;
  right: boolean;
};
type OpenTabLauncherItem = {
  id: OpenTabLauncherItemId;
  label: string;
  icon: LucideIcon;
  onOpen: () => void;
};
const EMPTY_SIDE_PANE_TABS: WorkspaceSidePaneState["tabs"] = [];
const EMPTY_TABS_SCROLL_MASK_EDGES: TabsScrollMaskEdges = {
  left: false,
  right: false,
};

function isTabInActiveSession(tab: WorkspaceSidePaneTab, activeTaskId: string | null) {
  return tab.ownerTaskId === undefined || tab.ownerTaskId === activeTaskId;
}

type TabSurfaceElement = ReactElement<React.ComponentProps<typeof SidePaneTabSurface>>;
interface CachedTabSurface {
  element: TabSurfaceElement;
  owner: SidePaneToolWindowOwner;
  detached: boolean;
  render: (tab: WorkspaceSidePaneTab, detached: boolean) => TabSurfaceElement;
}

function canShowTabWithoutExecutionWorkspace(tab: WorkspaceSidePaneTab) {
  return tab.type === "plan-detail" || tab.type === "selection-side-chat-pending";
}

function SuspendedBrowserSidePaneContent({
  tab,
}: {
  tab: BrowserSidePaneTab | BrowserUseSidePaneTab;
}) {
  const platform = usePlatform();
  const tabId = tab.type === "browser-use" ? tab.tabId : tab.id;
  const generation = tab.residencyGeneration ?? 0;

  useEffect(() => {
    if (tab.residency !== "suspended") return;
    // React effect 在旧 UnifiedBrowserView 提交 unmount 后运行；此时回 ack，main 才能安全
    // 关闭对应 guest WebContents，避免 suspend 被 render-process-gone 当成 crash 立即重建。
    // info 级打点：挂起换壳会先卸载 <webview>，若卸载瞬间
    // CDP 仍 attached 即打开主进程 UAF 窗口；这条日志把换壳时刻与 UnifiedBrowserView 的
    // 卸载打点对齐，用于归因 guest destroyed 的销毁者。
    logger.info("[browser-use] tab 换挂起壳，suspend ready ack", { generation, tabId });
    void platform.browserViewSuspendReady?.({ tabId, generation }).catch((error) => {
      logger.debug("[browser-use] suspend ready ack 失败", {
        error: error instanceof Error ? error.message : String(error),
        generation,
        tabId,
      });
    });
  }, [generation, platform, tab.residency, tabId]);

  return (
    <TabsContent
      value={tab.id}
      forceMount
      data-browser-tab-residency="suspended"
      className="relative z-10 h-full min-h-0 bg-background data-[state=inactive]:hidden"
    />
  );
}

function readViewportInlineIntersectionSize(element: HTMLElement | null) {
  if (!element || typeof window === "undefined") {
    return null;
  }

  const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0;
  if (viewportWidth <= 0) {
    return null;
  }

  const rect = element.getBoundingClientRect();
  const visibleLeft = Math.max(0, rect.left);
  const visibleRight = Math.min(viewportWidth, rect.right);
  return Math.max(0, Math.round(visibleRight - visibleLeft));
}

function useViewportInlineIntersectionSize<TElement extends HTMLElement>(
  elementRef: RefObject<TElement | null>,
  enabled: boolean,
) {
  const [visibleInlineSizePx, setVisibleInlineSizePx] = useState<number | null>(null);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") {
      setVisibleInlineSizePx(null);
      return;
    }

    const element = elementRef.current;
    if (!element) {
      setVisibleInlineSizePx(null);
      return;
    }

    let frameId: number | null = null;
    const update = () => {
      frameId = null;
      const next = readViewportInlineIntersectionSize(element);
      setVisibleInlineSizePx((current) => (current === next ? current : next));
    };
    const scheduleUpdate = () => {
      if (frameId !== null) {
        return;
      }

      if (typeof window.requestAnimationFrame !== "function") {
        update();
        return;
      }

      frameId = window.requestAnimationFrame(update);
    };

    update();
    window.addEventListener("resize", scheduleUpdate, { passive: true });
    window.addEventListener("scroll", scheduleUpdate, {
      capture: true,
      passive: true,
    });

    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleUpdate);
    resizeObserver?.observe(element);

    return () => {
      window.removeEventListener("resize", scheduleUpdate);
      window.removeEventListener("scroll", scheduleUpdate, { capture: true });
      resizeObserver?.disconnect();
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
    };
  }, [elementRef, enabled]);

  return visibleInlineSizePx;
}

function useWindowResizeSettling(enabled: boolean) {
  const [isResizeSettling, setIsResizeSettling] = useState(false);
  const resizeSettleTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") {
      setIsResizeSettling(false);
      return;
    }

    const finishSettling = () => {
      resizeSettleTimerRef.current = null;
      setIsResizeSettling(false);
    };

    const markSettling = () => {
      // 窗口 resize 期间，大文件 PreviewPane 的千行 Shadow DOM 会在每帧参与
      // React commit + Layout。这里只把 resize 视为短暂的不稳定阶段，等尺寸停止抖动后再恢复重内容。
      setIsResizeSettling((current) => (current ? current : true));
      if (resizeSettleTimerRef.current !== null) {
        window.clearTimeout(resizeSettleTimerRef.current);
      }
      resizeSettleTimerRef.current = window.setTimeout(
        finishSettling,
        PREVIEW_PANE_RESIZE_SETTLE_DELAY_MS,
      );
    };

    window.addEventListener("resize", markSettling, { passive: true });
    window.visualViewport?.addEventListener("resize", markSettling, {
      passive: true,
    });

    return () => {
      window.removeEventListener("resize", markSettling);
      window.visualViewport?.removeEventListener("resize", markSettling);
      if (resizeSettleTimerRef.current !== null) {
        window.clearTimeout(resizeSettleTimerRef.current);
        resizeSettleTimerRef.current = null;
      }
    };
  }, [enabled]);

  return isResizeSettling;
}

export function AnimatedSidePanePanel({
  services,
  isDesktop,
  isWindowsDesktop,
  isVisible,
  sidePaneState,
  executionState,
  sessionPreview,
  recentClosedSidePaneTabs,
  isBrowserOpen,
  supportsEmbeddedBrowser = true,
  ownerWorkspaceKey,
  ownerWorkspacePath,
  ownerWorkspaceIdentity,
  projectName,
  activeTaskTitle,
  getSidePaneTab,
  onSelectGitTabView,
  openWorkspaceKeys,
  onLocateToolWindowOwner,
  workspaceAbsPath,
  workspaceIdentity,
  workspaceRemoteSessionId,
  terminalExecutionScope,
  activeTaskId,
  sidePaneOwnerId,
  gitState,
  activeGitSourceId,
  panelRef,
  panelElementRef,
  onPanelResize,
  browserNavigationRequest,
  browserRestoreUrls,
  screenshotSurfaceRequest: screenshotSurfaceRequestProp = null,
  screenshotSurfaceTabId = null,
  fileChangeFindActiveIndex,
  fileChangeFindNavigationRequestId,
  fileChangeFindQuery,
  onFileChangeFindMatchCountChange,
  onCloseCodeViewer,
  onCloseGit,
  onActivateTab,
  onReorderTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseAllTabs,
  onReopenClosedTab,
  onOpenBrowserTab,
  onOpenWhiteboard: _onOpenWhiteboard,
  onOpenDeveloperTools,
  onOpenTerminalTab,
  onOpenReviewTab,
  onOpenSelectionSideConversation,
  onRevealGitFileInTree,
  onOpenBrowserUrl,
  onOpenCodeViewer,
  onOpenFileLink,
  onOpenSubagentSession,
  onOpenWorkflowActorSession,
  onOpenWorkflowWorkspace,
  onOpenWorkflowArtifact,
  onOpenWorkflowRun,
  onOpenBackgroundBash,
  onRefreshGit,
  onBrowserNavigationRequestHandled,
  onBrowserUrlChange,
  onBrowserPageMetadataChange,
  onSelectGitSource,
  frameClassName = "rounded-xl border border-border",
  captionControlsStyle,
  showWindowControls,
  onCloseSidePane,
  toggleSidePaneShortcutLabel,
  isNarrowWebLayout = false,
  isWorkspaceVisible = true,
  drawerId,
  drawerTriggerRef,
  drawerFallbackFocusRef,
}: {
  services: IServiceAccessor;
  frameClassName?: string;
  captionControlsStyle?: CSSProperties;
  showWindowControls?: boolean;
  onCloseSidePane?: () => void;
  toggleSidePaneShortcutLabel?: string;
  isNarrowWebLayout?: boolean;
  isWorkspaceVisible?: boolean;
  drawerId?: string;
  drawerTriggerRef?: RefObject<HTMLButtonElement | null>;
  drawerFallbackFocusRef?: RefObject<HTMLButtonElement | null>;
  isDesktop?: boolean;
  isWindowsDesktop?: boolean;
  isVisible: boolean;
  sidePaneState: WorkspaceSidePaneState | null;
  sessionPreview?: import("@/features/worktree/hooks/useActiveExecutionWorkspace.js").ExecutionWorkspaceView["preview"];
  executionState?: { pending: boolean; error?: string; retry?: () => void };
  recentClosedSidePaneTabs: RecentClosedSidePaneTab[];
  isBrowserOpen: boolean;
  supportsEmbeddedBrowser?: boolean;
  /** 与 useAppPanels 相同的原项目身份；执行目录不能用来筛选标签页。 */
  ownerWorkspaceKey: string;
  ownerWorkspacePath?: string;
  ownerWorkspaceIdentity?: string;
  projectName?: string;
  activeTaskTitle?: string;
  getSidePaneTab?: (
    workspaceKey: string,
    tabId: string,
  ) => import("@/features/app-shell/model/workspaceSidePane.js").WorkspaceSidePaneTab | undefined;
  openWorkspaceKeys?: readonly string[];
  onSelectGitTabView?: (
    tabId: string,
    view: import("@/features/git/store/commitReviewNavigationStore.js").GitWorkbenchView,
  ) => void;
  onLocateToolWindowOwner?: (owner: SidePaneToolWindowOwner) => void;
  workspaceAbsPath: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  terminalExecutionScope?: TerminalExecutionScope;
  activeTaskId: string | null;
  sidePaneOwnerId: string | null;
  gitState: ReturnType<typeof import("@/features/git/hooks/useGitRepository.js").useGitRepository>;
  activeGitSourceId: GitChangeSourceId;
  panelRef: RefObject<PanelImperativeHandle | null>;
  panelElementRef: RefObject<HTMLDivElement | null>;
  onPanelResize?: (size: import("react-resizable-panels").PanelSize) => void;
  browserNavigationRequest: BrowserNavigationRequest | null;
  browserRestoreUrls: Record<string, string>;
  screenshotSurfaceRequest?: BrowserViewScreenshotSurfacePreparePayload | null;
  screenshotSurfaceTabId?: string | null;
  fileChangeFindActiveIndex: number;
  fileChangeFindNavigationRequestId: number;
  fileChangeFindQuery: string;
  onFileChangeFindMatchCountChange: (count: number) => void;
  onCloseCodeViewer: () => void;
  onCloseGit: () => void;
  onActivateTab: (tabId: string) => void;
  onReorderTab: (activeTabId: string, overTabId: string) => void;
  onCloseTab: (tabId: string) => void | boolean | Promise<void | boolean>;
  onCloseOtherTabs: (tabId: string) => void;
  onCloseAllTabs: () => void;
  onReopenClosedTab: (tabId: string) => void;
  onOpenBrowserTab: () => void;
  onOpenWhiteboard: () => void;
  onOpenDeveloperTools: () => void;
  onOpenTerminalTab: () => void;
  onOpenReviewTab: () => void;
  onOpenSelectionSideConversation: () => void;
  onRevealGitFileInTree?: (path: string) => void;
  onOpenBrowserUrl: (url: string) => void;
  onOpenCodeViewer: (source: CodeViewerSource) => void;
  onOpenFileLink?: (target: MessageFileLinkTarget) => void;
  onOpenBackgroundBash?: (request: OpenBackgroundBashSideTabRequest) => void;
  onOpenSubagentSession: (request: OpenScopedSubagentSideTabRequest) => void;
  /** run 详情页里点 ask 节点 → 打开那个 actor 实例的 transcript tab。 */
  onOpenWorkflowActorSession?: (request: OpenScopedWorkflowActorSessionSideTabRequest) => void;
  /** run 详情页里点脚本行 → 打开该 run 的脚本 transcript tab，落到那一站。 */
  onOpenWorkflowWorkspace?: (request: OpenScopedWorkflowWorkspaceSideTabRequest) => void;
  /** run 详情页里点一张产物卡 → 打开那个产物的全尺寸查看 tab。 */
  onOpenWorkflowArtifact?: (request: OpenScopedWorkflowArtifactSideTabRequest) => void;
  /** run 目录页里点一行 → 打开那个 run 的详情页 tab（目录 → 详情是这一页存在的理由）。 */
  onOpenWorkflowRun?: (request: OpenScopedWorkflowRunSideTabRequest) => void;
  onRefreshGit: () => void;
  onBrowserNavigationRequestHandled: (requestId: string) => void;
  onBrowserUrlChange: (tabId: string, url: string) => void;
  onBrowserPageMetadataChange: (tabId: string, metadata: BrowserSidePaneMetadata) => void;
  onSelectGitSource: (value: GitChangeSourceId) => void;
}) {
  const { intl } = useLCodeIntl();
  const isOfficeMode = useIsOfficeMode();
  const developerToolsEnabled = useDeveloperToolsVisibility();
  const isDragCollapsible = !isVisible;
  const isResizeDisabled = isNarrowWebLayout || !isVisible;
  // 工作树执行身份与原项目不同；此前按执行身份筛选，已创建的审核标签页会被误隐藏。
  // 归属由 useAppPanels 冻结，显示层沿用同一 owner；文件/Git 操作仍用下方执行目录参数。
  const workspaceKey = ownerWorkspaceKey;
  const tabs = sidePaneState?.tabs ?? EMPTY_SIDE_PANE_TABS;
  const sessionFileViews = useMemo(
    () =>
      new Map(
        tabs.flatMap((tab) => {
          if (
            tab.type !== "code-viewer" ||
            tab.source.type !== "file" ||
            !tab.source.sessionFileLink ||
            (tab.ownerTaskId !== undefined && tab.ownerTaskId !== activeTaskId) ||
            !sessionPreview
          )
            return [];
          const mapped = resolveSessionPreviewPath(tab.source, sessionPreview.members);
          return [
            [
              tab.id,
              {
                error: mapped.error,
                source: mapped.path
                  ? {
                      ...tab.source,
                      path: mapped.path,
                      workspacePath: mapped.workspacePath,
                      workspaceIdentity: mapped.workspaceIdentity,
                    }
                  : tab.source,
              },
            ],
          ] as const;
        }),
      ),
    [tabs, activeTaskId, sessionPreview],
  );
  const screenshotSurfaceRequest = screenshotSurfaceRequestProp;
  const isScreenshotSurfaceActive = Boolean(screenshotSurfaceRequest);
  const screenshotSurfaceTab = screenshotSurfaceTabId
    ? tabs.find((tab) => tab.id === screenshotSurfaceTabId)
    : screenshotSurfaceRequest
      ? findScreenshotSurfaceTabForRender(tabs, screenshotSurfaceRequest)
      : undefined;
  const toolWindows = useSidePaneToolWindows({
    enabled: Boolean(isDesktop) && !isNarrowWebLayout,
    onCloseTab,
    onActivateTab,
    onLocateOwner: onLocateToolWindowOwner,
    isTabOpen: getSidePaneTab ? (key, id) => Boolean(getSidePaneTab(key, id)) : undefined,
    openWorkspaceKeys,
  });
  const [dockSlot, setDockSlot] = useState<HTMLDivElement | null>(null);
  const surfaceCache = useRef(new Map<string, CachedTabSurface>());
  const windowKey = (id: string) => sidePaneToolWindowKey(workspaceKey, id);
  const currentScopeKey = JSON.stringify([workspaceKey, activeTaskId]);
  const scopedTabs = useMemo(
    () =>
      getVisibleSidePaneTabs(tabs, {
        workspaceKey,
        ownerTaskId: sidePaneOwnerId,
      }),
    [sidePaneOwnerId, tabs, workspaceKey],
  );
  const reviewWindowRequests = useCommitReviewNavigationStore((state) => state.windowRequests);
  useEffect(() => {
    if (!toolWindows.available) return;
    for (const tab of scopedTabs) {
      if (tab.type !== "git") continue;
      const key = commitReviewNavigationKey(workspaceKey, undefined, tab.ownerTaskId ?? "");
      const token = reviewWindowRequests[key];
      if (!token) continue;
      const store = useCommitReviewNavigationStore.getState();
      // 子组件 layout effect 已注册同一 DOM；一次消费后迁移，重复请求由工具窗口 owner 激活现有窗口。
      if (!store.consumeWindowRequest(key, token)) continue;
      const resourceKey = sidePaneToolWindowKey(workspaceKey, tab.id);
      void toolWindows.detach(resourceKey, undefined, { width: 1100, height: 800 }).then(() => {
        if (!toolWindows.isDetached(resourceKey)) store.paneNavigation[key]?.open();
      });
    }
  }, [reviewWindowRequests, scopedTabs, toolWindows.available, toolWindows.detach]);
  const visibleTabs = useMemo(
    () => scopedTabs.filter((tab) => !toolWindows.isDetached(windowKey(tab.id))),
    [scopedTabs, toolWindows.version],
  );
  const activeTabId = sidePaneState?.activeTabId ?? "";
  const visibleActiveTab = visibleTabs.find((tab) => tab.id === activeTabId) ?? visibleTabs.at(-1);
  const visibleActiveTabId = visibleActiveTab?.id ?? "";
  const keepTabsWhileExecutionUnavailable =
    executionState && visibleTabs.some(canShowTabWithoutExecutionWorkspace);
  const showExecutionStatusOnly = Boolean(executionState && !keepTabsWhileExecutionUnavailable);
  const [isAddMenuOpen, setIsAddMenuOpen] = useState(false);
  // 标签条可能晚于外层 effect 通过 portal 挂载；普通 ref 不会触发监听器重新绑定。
  // 以真实 DOM 节点驱动同一尺寸 effect，替换/重新展开时自动清理旧监听并观察新视口。
  const [tabsScrollViewport, setTabsScrollViewport] = useState<HTMLDivElement | null>(null);
  const [tabsScrollContent, setTabsScrollContent] = useState<HTMLDivElement | null>(null);
  const [lockedContentWidthPx, setLockedContentWidthPx] = useState<number | null>(null);
  // 自动独立窗口必须先在折叠面板中注册原 DOM；不能通过展开侧栏来触发挂载。
  const shouldMountContent =
    shouldMountSidePaneContent(isVisible, tabs) ||
    scopedTabs.some(
      (tab) =>
        tab.type === "git" &&
        Boolean(
          reviewWindowRequests[
            commitReviewNavigationKey(workspaceKey, undefined, tab.ownerTaskId ?? "")
          ],
        ),
    );
  const [hasRenderedSidePane, setHasRenderedSidePane] = useState(shouldMountContent);
  const [tabsScrollMaskEdges, setTabsScrollMaskEdges] = useState<TabsScrollMaskEdges>({
    left: false,
    right: false,
  });
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const sidePaneVisibleInlineSizePx = useViewportInlineIntersectionSize(
    panelElementRef,
    hasRenderedSidePane,
  );
  const isWindowResizeSettling = useWindowResizeSettling(hasRenderedSidePane);
  const widthUnlockTimerRef = useRef<number | null>(null);
  const previousIsVisibleRef = useRef(isVisible);
  const panelLayout = resolveAnimatedSidePanePanelLayout();
  const hasReviewTab = visibleTabs.some((tab) => tab.type === "git");
  const canOpenSelectionSideConversation = shouldOfferSelectionSideConversation({
    activeTaskId,
  });
  const tabDragSensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 4,
      },
    }),
  );

  const handleTabDragStart = (event: DragStartEvent) => {
    setDraggingTabId(String(event.active.id));
  };

  const handleTabDragEnd = (event: DragEndEvent) => {
    setDraggingTabId(null);
    const { active, over } = event;
    const rect = active.rect.current.translated;
    const paneRect = panelElementRef.current?.getBoundingClientRect();
    if (
      toolWindows.available &&
      visibleTabs.find((tab) => tab.id === String(active.id))?.type !==
        "selection-side-chat-pending" &&
      rect &&
      paneRect &&
      (rect.left + rect.width / 2 < paneRect.left - 24 ||
        rect.top > paneRect.bottom + 24 ||
        rect.bottom < paneRect.top - 24 ||
        rect.left > paneRect.right + 24)
    ) {
      const pointer = event.activatorEvent as PointerEvent;
      void toolWindows.detach(windowKey(String(active.id)), {
        left: pointer.screenX + event.delta.x - 100,
        top: pointer.screenY + event.delta.y - 20,
      });
      return;
    }
    if (!over || active.id === over.id) {
      return;
    }

    onReorderTab(String(active.id), String(over.id));
  };

  const handleTabDragCancel = () => {
    setDraggingTabId(null);
  };

  const readInitialExpandedContentWidthPx = () => {
    const panelElement = panelElementRef.current;
    const panelGroupElement = panelElement?.parentElement;
    const panelGroupWidthPx = Math.round(panelGroupElement?.getBoundingClientRect().width ?? 0);

    if (!Number.isFinite(panelGroupWidthPx) || panelGroupWidthPx <= 0) {
      return null;
    }

    return Math.round(panelGroupWidthPx * SIDE_PANE_DEFAULT_EXPANDED_RATIO);
  };

  useEffect(() => {
    if (shouldMountContent) {
      // side pane 收起动画原本依赖外层 panel 的 opacity/flex-grow 过渡，
      // 但这里之前把内容写成 `isVisible && sidePaneState ? ... : null`，
      // 一收起就会先把 Tabs/Git/Browser 整块卸载，动画还没走完内容就没了。
      // 改成首次打开后保持挂载，后续收起只隐藏不卸载，这样动画和内部状态都能一起保留。
      setHasRenderedSidePane(true);
    }
  }, [shouldMountContent]);

  useEffect(() => {
    const previousIsVisible = previousIsVisibleRef.current;
    previousIsVisibleRef.current = isVisible;

    if (widthUnlockTimerRef.current !== null) {
      window.clearTimeout(widthUnlockTimerRef.current);
      widthUnlockTimerRef.current = null;
    }

    if (isNarrowWebLayout) {
      // 抽屉没有 split 宽度动画；沿用锁宽会把桌面宽度带入手机，导致内容溢出。
      setLockedContentWidthPx(null);
      return;
    }

    if (previousIsVisible && !isVisible) {
      const currentPanelWidthPx = Math.round(
        panelElementRef.current?.getBoundingClientRect().width ?? 0,
      );
      // side pane 收起时内容层会跟着外层 panel 一起参与过渡，
      // 这里在收起前锁住当前像素宽度，避免内部 Tabs/Git/Browser 先重新排版后再淡出。
      setLockedContentWidthPx(currentPanelWidthPx > 0 ? currentPanelWidthPx : null);
      return;
    }

    if (!previousIsVisible && isVisible) {
      // 首次展开没有“上一次收起前宽度”可复用，内容会先以 0 宽度参与布局再被撑开。
      // 这里用 PanelGroup 的真实像素宽度换算默认展开宽度，先给内容层一个接近最终态的锁宽；
      // 等 200ms 过渡结束后再移除固定宽度，恢复成普通自适应布局。
      setLockedContentWidthPx(
        (currentWidthPx) => currentWidthPx ?? readInitialExpandedContentWidthPx(),
      );
      widthUnlockTimerRef.current = window.setTimeout(() => {
        setLockedContentWidthPx(null);
        widthUnlockTimerRef.current = null;
      }, SIDE_PANE_CONTENT_WIDTH_LOCK_DURATION_MS);
    }
  }, [isNarrowWebLayout, isVisible, panelElementRef]);

  useEffect(() => {
    return () => {
      if (widthUnlockTimerRef.current !== null) {
        window.clearTimeout(widthUnlockTimerRef.current);
      }
    };
  }, []);

  const lockedContentStyle: CSSProperties | undefined =
    !isNarrowWebLayout && lockedContentWidthPx !== null
      ? {
          width: `${lockedContentWidthPx}px`,
        }
      : undefined;

  useEffect(() => {
    const viewport = tabsScrollViewport;
    const content = tabsScrollContent;

    if (!viewport || !content) {
      // sidePaneState 为空或内容尚未挂载时 refs 会持续为空。
      // 这里不能每次写入新的 mask 对象，否则 effect 会在空 tabs 阶段反复触发更新。
      setTabsScrollMaskEdges((current) =>
        current.left || current.right ? EMPTY_TABS_SCROLL_MASK_EDGES : current,
      );
      return;
    }

    const updateOverflowState = () => {
      const maxScrollLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
      const addButton = viewport.parentElement?.querySelector<HTMLElement>(
        "[data-side-pane-add-tab-trigger]",
      );
      const addButtonWidth = addButton?.getBoundingClientRect().width ?? 0;
      // 旧判定直接读取 content.scrollWidth，但 overflow 状态本身会把新增按钮
      // 移进/移出 content 并改变 viewport 宽度，临界区会形成 ResizeObserver 反馈环。
      // 这里统一还原“新增按钮位于 tabs 末尾”的假想布局，只用稳定的最小宽度预算判定。
      const isOverflowing = resolveSidePaneTabsOverflow({
        addButtonInside: Boolean(addButton && content.contains(addButton)),
        addButtonWidth,
        tabCount: visibleTabs.length,
        viewportWidth: viewport.clientWidth,
      });
      // tabs 溢出时不能两侧一直显示渐变 mask：滚动到起点/终点也像还能继续滚。
      // 这里把 mask 和实际 scrollLeft 绑定，只提示仍可继续滚动的一侧。
      setTabsScrollMaskEdges((current) => {
        const next = {
          left: isOverflowing && viewport.scrollLeft > 1,
          right: isOverflowing && viewport.scrollLeft < maxScrollLeft - 1,
        };

        if (current.left === next.left && current.right === next.right) {
          return current;
        }

        return next;
      });
    };

    const revealActiveTab = () => {
      if (viewport.clientWidth === 0) return;
      const activeTab = Array.from(
        content.querySelectorAll<HTMLElement>("[data-side-pane-tab-id]"),
      ).find((element) => element.dataset.sidePaneTabId === visibleActiveTabId);
      if (!activeTab) return;

      // 旧逻辑只在 active ID 变化时滚动，拖窄面板后当前项会留在视口外。
      // 激活与尺寸变化共用真实边界；用户手动滚动只更新 mask，不强制拉回。
      const bounds = viewport.getBoundingClientRect();
      const rect = activeTab.getBoundingClientRect();
      const delta =
        rect.left < bounds.left ? rect.left - bounds.left : Math.max(0, rect.right - bounds.right);
      if (delta !== 0) viewport.scrollBy({ left: delta, behavior: "instant" });
    };

    // 合并同帧的激活、重排与尺寸变化，避免读取半完成的布局或重复滚动。
    let rafId: number | null = null;
    const debouncedUpdate = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        revealActiveTab();
        updateOverflowState();
      });
    };

    debouncedUpdate();
    viewport.addEventListener("scroll", updateOverflowState, {
      passive: true,
    });

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", debouncedUpdate);
      return () => {
        viewport.removeEventListener("scroll", updateOverflowState);
        window.removeEventListener("resize", debouncedUpdate);
        if (rafId !== null) cancelAnimationFrame(rafId);
      };
    }

    const resizeObserver = new ResizeObserver(debouncedUpdate);
    resizeObserver.observe(viewport);
    resizeObserver.observe(content);
    window.addEventListener("resize", debouncedUpdate);

    return () => {
      resizeObserver.disconnect();
      viewport.removeEventListener("scroll", updateOverflowState);
      window.removeEventListener("resize", debouncedUpdate);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [tabsScrollViewport, tabsScrollContent, visibleActiveTabId, visibleTabs]);

  const addTabMenu = (
    <DropdownMenu open={isAddMenuOpen} onOpenChange={setIsAddMenuOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-md"
          className="shrink-0"
          data-side-pane-add-trigger
          data-side-pane-add-tab-trigger=""
          aria-label={intl.formatMessage({
            id: "sidePane.addTab",
          })}
        >
          <PlusIcon className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {canOpenSelectionSideConversation ? (
          <DropdownMenuItem
            data-side-pane-add-item="selection-side-conversation"
            onSelect={onOpenSelectionSideConversation}
          >
            <MessageSquareTextIcon className="size-4" />
            <span>{intl.formatMessage({ id: "sidePane.newSelectionChat" })}</span>
          </DropdownMenuItem>
        ) : null}
        {!isOfficeMode && !hasReviewTab ? (
          <DropdownMenuItem
            onSelect={() => {
              onOpenReviewTab();
            }}
          >
            <FileDiffIcon className="size-4" />
            <span>{intl.formatMessage({ id: "sidePane.review" })}</span>
          </DropdownMenuItem>
        ) : null}
        {/* 画板入口未启用 */}
        {/* <DropdownMenuItem
          onSelect={() => {
            onOpenWhiteboard();
          }}
        >
          <PaletteIcon className="size-4" />
          <span>{intl.formatMessage({ id: "whiteboard.title" })}</span>
        </DropdownMenuItem> */}
        {!isOfficeMode ? (
          <DropdownMenuItem
            data-side-pane-add-item="terminal"
            onSelect={() => {
              onOpenTerminalTab();
            }}
          >
            <SquareTerminalIcon className="size-4" />
            <span>{intl.formatMessage({ id: "terminal.title" })}</span>
          </DropdownMenuItem>
        ) : null}
        {supportsEmbeddedBrowser ? (
          <DropdownMenuItem
            data-side-pane-add-item="browser"
            onSelect={() => {
              onOpenBrowserTab();
            }}
          >
            <GlobeIcon className="size-4" />
            <span>{intl.formatMessage({ id: "browser.title" })}</span>
          </DropdownMenuItem>
        ) : null}
        {developerToolsEnabled ? (
          <DropdownMenuItem
            data-side-pane-add-item="developer-tools"
            onSelect={() => {
              onOpenDeveloperTools();
            }}
          >
            <BugIcon className="size-4" />
            <span>{intl.formatMessage({ id: "developerTools.title" })}</span>
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const openTabLauncherItemById: Record<OpenTabLauncherItemId, OpenTabLauncherItem> = {
    "selection-side-conversation": {
      id: "selection-side-conversation",
      label: intl.formatMessage({ id: "sidePane.newSelectionChat" }),
      icon: MessageSquareTextIcon,
      onOpen: onOpenSelectionSideConversation,
    },
    review: {
      id: "review",
      label: intl.formatMessage({ id: "sidePane.review" }),
      icon: FileDiffIcon,
      onOpen: onOpenReviewTab,
    },
    terminal: {
      id: "terminal",
      label: intl.formatMessage({ id: "terminal.title" }),
      icon: SquareTerminalIcon,
      onOpen: onOpenTerminalTab,
    },
    browser: {
      id: "browser",
      label: intl.formatMessage({ id: "browser.title" }),
      icon: GlobeIcon,
      onOpen: onOpenBrowserTab,
    },
    "developer-tools": {
      id: "developer-tools",
      label: intl.formatMessage({ id: "developerTools.title" }),
      icon: BugIcon,
      onOpen: onOpenDeveloperTools,
    },
  };
  const openTabLauncherItems: OpenTabLauncherItem[] = resolveOpenTabLauncherItemIds({
    canOpenSelectionSideConversation,
    developerToolsEnabled,
    hasReviewTab,
    supportsEmbeddedBrowser,
  })
    .filter((itemId) => !isOfficeMode || (itemId !== "terminal" && itemId !== "review"))
    .map((itemId) => openTabLauncherItemById[itemId]);
  const closeSidePaneButton =
    isVisible && !isNarrowWebLayout && onCloseSidePane ? (
      <div className="flex shrink-0 items-center gap-0.5 [app-region:no-drag]">
        <WorkspaceSidePaneToggleButton
          isSidePaneOpen
          onToggleSidePane={onCloseSidePane}
          shortcutLabel={toggleSidePaneShortcutLabel}
        />
        {showWindowControls && !executionState ? <DesktopWindowControls /> : null}
      </div>
    ) : null;
  const sidePaneTabOverview = (
    <SidePaneTabOverview
      tabs={visibleTabs}
      activeTabId={visibleActiveTabId}
      recentClosedTabs={recentClosedSidePaneTabs}
      labels={{
        title: intl.formatMessage({ id: "sidePane.tabOverview" }),
        searchPlaceholder: intl.formatMessage({
          id: "sidePane.searchTabs",
        }),
        openTabs: intl.formatMessage({ id: "sidePane.openTabs" }),
        recentlyClosedTabs: intl.formatMessage({
          id: "sidePane.recentlyClosedTabs",
        }),
        noResults: intl.formatMessage({ id: "sidePane.noTabsFound" }),
        closeTab: (title) => intl.formatMessage({ id: "sidePane.closeTab" }, { title }),
        relativeTime: (timestamp) => formatTaskRelativeTime(timestamp, intl),
        browserTitle: intl.formatMessage({ id: "browser.title" }),
        reviewTitle: intl.formatMessage({ id: "sidePane.review" }),
        codeViewerTitle: intl.formatMessage({ id: "codeViewer.title" }),
        treemappingTitle: intl.formatMessage({ id: "treemapping.title" }),
        whiteboardTitle: intl.formatMessage({ id: "whiteboard.title" }),
        modelTrajectoryTitle: intl.formatMessage({
          id: "modelTrajectory.title",
        }),
        developerToolsTitle: intl.formatMessage({
          id: "developerTools.title",
        }),
        terminalTitle: intl.formatMessage({ id: "terminal.title" }),
        subagentTypeLabel: intl.formatMessage({ id: "sidePane.subagent" }),
        subagentDirectoryTitle: intl.formatMessage({
          id: "sidePane.subagentDirectory",
        }),
        selectionChatTitle: intl.formatMessage({
          id: "sidePane.selectionChat",
        }),
        planTitle: intl.formatMessage({ id: "planTool.panel.planTab" }),
        workflowRunTitle: intl.formatMessage({ id: "sidePane.workflowRun" }),
        workflowDirectoryTitle: intl.formatMessage({ id: "sidePane.workflowDirectory" }),
        workflowActorTitle: intl.formatMessage({ id: "sidePane.workflowActor" }),
        workflowScriptTitle: intl.formatMessage({ id: "sidePane.workflowScript" }),
        workflowArtifactTitle: intl.formatMessage({ id: "sidePane.workflowArtifact" }),
      }}
      onActivateTab={onActivateTab}
      onCloseTab={onCloseTab}
      onReopenClosedTab={onReopenClosedTab}
    />
  );
  const openTabLauncher = (
    <div className="side-pane-open-tab-shell flex h-full min-h-0 flex-col bg-background">
      {
        <div
          className={cn(
            "flex min-h-9 shrink-0 items-center justify-end px-2",
            isDesktop && "[app-region:drag]",
          )}
          style={captionControlsStyle}
        >
          {sidePaneTabOverview}
          {addTabMenu}
          {closeSidePaneButton}
        </div>
      }
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-5 py-10">
        <div className="side-pane-open-tab-content flex w-full max-w-[20rem] flex-col gap-5">
          <div className="flex flex-col gap-2 text-center">
            <h2 className="text-ui-lg font-semibold text-foreground">
              {intl.formatMessage({ id: "sidePane.openTab" })}
            </h2>
            <p className="text-ui-base leading-5 text-foreground-subtle">
              {intl.formatMessage({ id: "sidePane.openTabDescription" })}
            </p>
          </div>
          <div className="side-pane-open-tab-list flex w-full flex-col gap-2">
            {openTabLauncherItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-side-pane-open-tab-item={item.id}
                  className="side-pane-open-tab-button flex min-h-9 min-w-0 items-center gap-3 rounded-lg bg-surface px-3 text-ui-base font-medium text-foreground transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={item.onOpen}
                >
                  <Icon className="size-4 text-foreground-subtle" />
                  <span className="side-pane-open-tab-button-label min-w-0 flex-1 truncate text-left">
                    {item.label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
  const draggingTab = draggingTabId
    ? (visibleTabs.find((tab) => tab.id === draggingTabId) ?? null)
    : null;

  const nextSurfaces = new Map<string, CachedTabSurface>();
  (hasRenderedSidePane || shouldMountContent ? tabs : EMPTY_SIDE_PANE_TABS)
    .filter((tab) => !tab.workspaceKey || tab.workspaceKey === workspaceKey)
    .forEach((tab) => {
      const resourceKey = windowKey(tab.id);
      const detached = toolWindows.isDetached(resourceKey);
      // Electron 在已连接的 webview 换父节点时会销毁 guest。首次直接挂到真实插槽，
      // 避免先接入隐藏 anchor，再因 dock ref 就绪而重建。独立窗口继续持有原节点。
      if (!detached && !dockSlot && (tab.type === "browser" || tab.type === "browser-use")) return;
      const cached = surfaceCache.current.get(resourceKey);
      const sessionFile =
        tab.type === "code-viewer" && tab.source.type === "file" && tab.source.sessionFileLink;
      if (detached && cached?.detached && !sessionFile) {
        nextSurfaces.set(resourceKey, { ...cached, element: cached.render(tab, true) });
        return;
      }
      const sessionId =
        tab.type === "browser-use"
          ? tab.sessionId
          : tab.ownerTaskId !== undefined
            ? tab.ownerTaskId
            : activeTaskId;
      const owner: SidePaneToolWindowOwner = {
        workspacePath: ownerWorkspacePath ?? workspaceAbsPath,
        workspaceIdentity: ownerWorkspaceIdentity,
        remoteSessionId: workspaceRemoteSessionId,
        sessionId,
        projectName:
          projectName ||
          (ownerWorkspacePath ?? workspaceAbsPath).split(/[\\/]/).filter(Boolean).at(-1) ||
          workspaceKey,
        sessionTitle:
          sessionId === activeTaskId && activeTaskTitle
            ? activeTaskTitle
            : intl.formatMessage({
                id: sessionId ? "sidePane.untitledOwnerSession" : "sidePane.draftOwnerSession",
              }),
      };
      const render = (tab: WorkspaceSidePaneTab, detached: boolean) => {
        const inOwner = (command: () => void) => {
          if (detached) void toolWindows.runInOwner(resourceKey, command);
          else command();
        };
        const executionBlocked =
          Boolean(executionState) &&
          !canShowTabWithoutExecutionWorkspace(tab) &&
          (!detached || sessionFile);
        const selected = detached || (!executionBlocked && tab.id === visibleActiveTabId);
        const tabVisible = detached || (!executionBlocked && isVisible);
        const content = () => {
          if (sessionFile && !isTabInActiveSession(tab, activeTaskId)) {
            return (
              <p role="status" className="p-3 text-ui-base">
                {intl.formatMessage({ id: "sidePane.sessionScopeLost" })}
              </p>
            );
          }
          if (sessionFile && detached && executionBlocked) {
            return (
              <p role="status" className="p-3 text-ui-base">
                {executionState?.error ?? intl.formatMessage({ id: "sidePane.executionLoading" })}
              </p>
            );
          }
          // 停放不可见标签仍会挂载正文。执行目录未知时，文件、Git 和终端不能从占位项目路径启动。
          if (
            executionBlocked &&
            (tab.type === "code-viewer" ||
              tab.type === "git" ||
              tab.type === "terminal" ||
              tab.type === "treemapping")
          ) {
            return null;
          }
          if (
            (tab.type === "browser" || tab.type === "browser-use") &&
            !shouldMountBrowserTabGuest(tab)
          ) {
            return <SuspendedBrowserSidePaneContent key={tab.id} tab={tab} />;
          }
          const fileView = sessionFileViews.get(tab.id);
          if (fileView?.error)
            return (
              <p role="alert" className="p-3 text-ui-base">
                {intl.formatMessage({ id: fileView.error })}
              </p>
            );
          if (tab.type === "browser-use") {
            return (
              <BrowserUseSidePaneContent
                key={tab.id}
                tab={tab}
                isPanelVisible={tabVisible}
                isSelected={selected}
                isCurrentTask={tab.sessionId === sidePaneOwnerId}
                screenshotSurfaceRequest={
                  screenshotSurfaceTab?.id === tab.id ? screenshotSurfaceRequest : null
                }
                // restoring guest 的完整 history 由 main 在 did-attach 后写入；
                // renderer 同时消费 initialUrl 会抢先提交导航，使 Chromium 拒绝 restore。
                initialUrl={tab.residency === "restoring" ? undefined : browserRestoreUrls[tab.id]}
                workspacePath={workspaceAbsPath}
                workspaceIdentity={workspaceIdentity}
                residencyGeneration={tab.residencyGeneration}
                onUrlChange={(url) => onBrowserUrlChange(tab.id, url)}
                onPageMetadataChange={(metadata) => onBrowserPageMetadataChange(tab.id, metadata)}
              />
            );
          }
          return (
            <TabsContent
              key={tab.id}
              value={tab.id}
              forceMount
              className="relative z-10 h-full min-h-0 bg-background data-[state=inactive]:hidden"
            >
              {tab.type === "bash-output" ? (
                <BackgroundBashOutputSidePane
                  tab={tab}
                  visible={tabVisible && selected}
                  onOpenCodeViewer={(source) => inOwner(() => onOpenCodeViewer(source))}
                />
              ) : tab.type === "subagent-session" ? (
                <SubagentSessionSidePane
                  tab={tab}
                  focused={tabVisible && selected}
                  onOpenBrowserUrl={(url) => inOwner(() => onOpenBrowserUrl(url))}
                  onOpenCodeViewer={(source) => inOwner(() => onOpenCodeViewer(source))}
                  onOpenFileLink={
                    onOpenFileLink ? (request) => inOwner(() => onOpenFileLink(request)) : undefined
                  }
                  onOpenSubagentSession={(request) => inOwner(() => onOpenSubagentSession(request))}
                  onOpenBackgroundBash={
                    onOpenBackgroundBash
                      ? (request) => inOwner(() => onOpenBackgroundBash(request))
                      : undefined
                  }
                />
              ) : tab.type === "subagent-directory" ? (
                <SubagentDirectorySidePane
                  tab={tab}
                  onOpenSubagentSession={(request) => inOwner(() => onOpenSubagentSession(request))}
                />
              ) : tab.type === "selection-side-chat-pending" ? (
                <SelectionSideChatPendingPane tab={tab} />
              ) : tab.type === "selection-side-chat" ? (
                <SelectionSideChatPane
                  tab={tab}
                  focused={tabVisible && selected}
                  onOpenBrowserUrl={(url) => inOwner(() => onOpenBrowserUrl(url))}
                  onOpenCodeViewer={(source) => inOwner(() => onOpenCodeViewer(source))}
                  onOpenFileLink={
                    onOpenFileLink ? (request) => inOwner(() => onOpenFileLink(request)) : undefined
                  }
                  onUnavailable={onCloseTab}
                />
              ) : tab.type === "plan-detail" ? (
                <PlanDetailSidePane
                  tab={tab}
                  onOpenBrowserUrl={(url) => inOwner(() => onOpenBrowserUrl(url))}
                  onOpenCodeViewer={
                    executionState ? undefined : (source) => inOwner(() => onOpenCodeViewer(source))
                  }
                  onOpenFileLink={
                    !executionState && onOpenFileLink
                      ? (request) => inOwner(() => onOpenFileLink(request))
                      : undefined
                  }
                />
              ) : tab.type === "workflow-run" ? (
                <WorkflowRunSidePane
                  tab={tab}
                  {...(onOpenWorkflowActorSession === undefined
                    ? {}
                    : { onOpenWorkflowActorSession })}
                  {...(onOpenWorkflowArtifact === undefined ? {} : { onOpenWorkflowArtifact })}
                  {...(onOpenWorkflowRun === undefined ? {} : { onOpenWorkflowRun })}
                  {...(onOpenWorkflowWorkspace === undefined ? {} : { onOpenWorkflowWorkspace })}
                />
              ) : tab.type === "workflow-directory" ? (
                // 类型分支必须先收窄，回调缺席在**分支内部**处理：把
                // `&& onOpenWorkflowRun` 写进条件会让这个 tab 类型继续留在后面
                // 那些分支的联合里（browser 分支于是拿它去读 residency）。
                onOpenWorkflowRun ? (
                  <WorkflowRunDirectorySidePane
                    tab={tab}
                    onOpenWorkflowRun={(request) => inOwner(() => onOpenWorkflowRun(request))}
                  />
                ) : null
              ) : tab.type === "workflow-actor-session" ? (
                <WorkflowActorSessionSidePane
                  tab={tab}
                  focused={tabVisible && selected}
                  onOpenBrowserUrl={(url) => inOwner(() => onOpenBrowserUrl(url))}
                  onOpenCodeViewer={(source) => inOwner(() => onOpenCodeViewer(source))}
                  onOpenFileLink={
                    onOpenFileLink ? (request) => inOwner(() => onOpenFileLink(request)) : undefined
                  }
                  // 可选导航能力缺席时不能包装成必有函数，否则类型失真且点击会调用 undefined。
                  onOpenWorkflowRun={
                    onOpenWorkflowRun
                      ? (request) => inOwner(() => onOpenWorkflowRun(request))
                      : undefined
                  }
                />
              ) : tab.type === "workflow-workspace" ? (
                <WorkflowWorkspaceSidePane
                  tab={tab}
                  focused={tabVisible && selected}
                  onOpenCodeViewer={(source) => inOwner(() => onOpenCodeViewer(source))}
                />
              ) : tab.type === "workflow-artifact" ? (
                // 「在工作区显示」复用 Git 面板那条文件树 reveal（同一个宿主回调），
                // 不新造第二条定位路径。
                <WorkflowArtifactSidePane
                  tab={tab}
                  onOpenBrowserUrl={(url) => inOwner(() => onOpenBrowserUrl(url))}
                  {...(onRevealGitFileInTree === undefined
                    ? {}
                    : { onRevealFileInTree: onRevealGitFileInTree })}
                />
              ) : tab.type === "code-viewer" ? (
                <PreviewPane
                  markdownSelectionTarget={{ sessionId: activeTaskId, workspaceKey }}
                  source={fileView?.source ?? tab.source}
                  onClose={() => {
                    if (detached) void onCloseTab(tab.id);
                    else onCloseCodeViewer();
                  }}
                  workspacePath={workspaceAbsPath}
                  onOpenBrowserUrl={(url) => inOwner(() => onOpenBrowserUrl(url))}
                  onOpenCodeViewer={(source) => inOwner(() => onOpenCodeViewer(source))}
                  // inactive/窄条/resize 中的 code preview 不应继续让
                  // @pierre/diffs 的千行 Shadow DOM 参与布局；这里只裁剪 body，保留 tab/source/file state。
                  renderHeavyContent={shouldRenderPreviewPaneHeavyContent({
                    isActiveTab: selected,
                    // video/audio 原生全屏会触发 resize，resize settling
                    // 期间必须保持当前媒体节点挂载，否则浏览器会立即退出全屏。
                    isMediaPreview:
                      tab.source.type === "media" ||
                      (tab.source.type === "file" && inferMediaPreview(tab.source.path) !== null),
                    isResizeSettling: isWindowResizeSettling,
                    isSidePaneVisible: tabVisible,
                    visibleInlineSizePx: detached ? null : sidePaneVisibleInlineSizePx,
                  })}
                />
              ) : tab.type === "git" ? (
                <SidePaneGitState
                  detached={detached}
                  owner={owner}
                  executionPath={workspaceAbsPath}
                  executionIdentity={workspaceIdentity}
                  gitState={gitState}
                  selectedSourceId={activeGitSourceId}
                  onSelectSource={onSelectGitSource}
                  onRefresh={onRefreshGit}
                >
                  {({
                    gitState: paneGitState,
                    selectedSourceId: paneSource,
                    onSelectSource: selectPaneSource,
                    onRefresh: refreshPane,
                  }) => (
                    <GitReviewSidePane
                      workspaceKey={workspaceKey}
                      sessionId={owner.sessionId}
                      workspacePath={workspaceAbsPath}
                      workspaceIdentity={workspaceIdentity}
                      workspaceRemoteSessionId={workspaceRemoteSessionId}
                      visible={tabVisible && selected}
                      view={tab.view ?? "changes"}
                      onRefresh={refreshPane}
                      onSelectView={
                        onSelectGitTabView
                          ? (view) => {
                              onSelectGitTabView(tab.id, view);
                              toolWindows.refreshSurfaces();
                            }
                          : undefined
                      }
                    >
                      <GitPane
                        workspacePath={workspaceAbsPath}
                        workspaceIdentity={workspaceIdentity}
                        workspaceRemoteSessionId={workspaceRemoteSessionId}
                        gitState={paneGitState}
                        isDesktop={isDesktop}
                        selectedSourceId={paneSource}
                        fileChangeFindActiveIndex={fileChangeFindActiveIndex}
                        fileChangeFindNavigationRequestId={fileChangeFindNavigationRequestId}
                        fileChangeFindQuery={fileChangeFindQuery}
                        onFileChangeFindMatchCountChange={onFileChangeFindMatchCountChange}
                        onSelectSource={selectPaneSource}
                        onClose={() => {
                          if (detached) void onCloseTab(tab.id);
                          else onCloseGit();
                        }}
                        onRefresh={refreshPane}
                        onRevealFileInTree={
                          onRevealGitFileInTree
                            ? (request) => inOwner(() => onRevealGitFileInTree(request))
                            : undefined
                        }
                      />
                    </GitReviewSidePane>
                  )}
                </SidePaneGitState>
              ) : tab.type === "treemapping" ? (
                <TreemappingPane
                  activeTaskId={activeTaskId}
                  workspacePath={workspaceAbsPath}
                  workspaceIdentity={workspaceIdentity}
                  source={tab.source ?? { kind: "current" }}
                />
              ) : tab.type === "whiteboard" ? (
                <WhiteboardPane
                  workspacePath={workspaceAbsPath}
                  workspaceIdentity={workspaceIdentity}
                  boardId={tab.boardId}
                />
              ) : tab.type === "model-trajectory" ? (
                <ModelTrajectoryPane
                  taskId={tab.taskId}
                  title={tab.title}
                  workspacePath={workspaceAbsPath}
                  workspaceIdentity={workspaceIdentity}
                  onClose={() => onCloseTab(tab.id)}
                />
              ) : tab.type === "developer-tools" ? (
                <ServiceProvider services={services}>
                  <DeveloperToolsPane
                    workspacePath={workspaceAbsPath}
                    workspaceIdentity={workspaceIdentity}
                    taskId={activeTaskId}
                    enabled={tabVisible && selected}
                  />
                </ServiceProvider>
              ) : tab.type === "terminal" ? (
                <SidePaneTerminalPane
                  services={services}
                  sessionId={tab.id}
                  workspaceKey={workspaceKey}
                  // 默认 cwd 是原项目；由 Host 按本 tab 会话选择 checkout，不借活动 task 的目录。
                  cwd={
                    terminalExecutionScope &&
                    (!tab.cwd || tab.cwd === terminalExecutionScope.workspacePath)
                      ? undefined
                      : (tab.cwd ?? workspaceAbsPath)
                  }
                  executionScope={
                    terminalExecutionScope
                      ? {
                          ...terminalExecutionScope,
                          sessionId: tab.ownerTaskId ?? undefined,
                          remoteSessionId:
                            tab.remoteSessionId ?? terminalExecutionScope.remoteSessionId,
                          // 隐藏旧 tab 仍归其创建会话，不能把当前 task 的 expected binding 套给它。
                          executionBindingId:
                            tab.ownerTaskId === terminalExecutionScope.sessionId
                              ? terminalExecutionScope.executionBindingId
                              : undefined,
                          environmentRef:
                            tab.ownerTaskId === terminalExecutionScope.sessionId
                              ? terminalExecutionScope.environmentRef
                              : undefined,
                        }
                      : {
                          workspacePath: tab.cwd ?? workspaceAbsPath,
                          workspaceIdentity,
                          sessionId: tab.ownerTaskId ?? undefined,
                          remoteSessionId: tab.remoteSessionId ?? workspaceRemoteSessionId,
                        }
                  }
                  isVisible={tabVisible && selected}
                  isWindowsDesktop={isWindowsDesktop}
                  onOpenBrowserUrl={(url) => inOwner(() => onOpenBrowserUrl(url))}
                />
              ) : (
                <HumanBrowserView
                  browserKey={tab.id}
                  workspaceKey={tab.workspaceKey ?? workspaceKey}
                  agentOpened={tab.agentOpened}
                  deferEmptyGuest
                  isResidencyRestore={tab.residency === "restoring"}
                  isVisible={tabVisible && (detached || isBrowserOpen) && selected}
                  isSelected={selected}
                  isCurrentTask={tab.ownerTaskId === sidePaneOwnerId}
                  // restoring 只挂载不会提交 document 的 bootstrap URL，
                  // 由 main 独占 pageState/URL 恢复事务。
                  initialUrl={
                    tab.residency === "restoring"
                      ? undefined
                      : (browserRestoreUrls[tab.id] ?? tab.initialUrl)
                  }
                  faviconUrl={tab.faviconUrl}
                  workspacePath={workspaceAbsPath}
                  workspaceIdentity={workspaceIdentity}
                  remoteSessionId={tab.remoteSessionId ?? workspaceRemoteSessionId}
                  residencyGeneration={tab.residencyGeneration}
                  sessionId={tab.ownerTaskId ?? "unscoped"}
                  onUrlChange={(url) => onBrowserUrlChange(tab.id, url)}
                  onPageMetadataChange={(metadata) => onBrowserPageMetadataChange(tab.id, metadata)}
                  navigationRequest={
                    browserNavigationRequest && browserNavigationRequest.targetTabId === tab.id
                      ? {
                          id: browserNavigationRequest.id,
                          url: browserNavigationRequest.url,
                        }
                      : null
                  }
                  onNavigationRequestHandled={onBrowserNavigationRequestHandled}
                />
              )}
            </TabsContent>
          );
        };
        return (
          <SidePaneTabSurface
            key={resourceKey}
            id={resourceKey}
            tabId={tab.id}
            title={getSidePaneTabTitle(tab, intl.formatMessage)}
            selected={
              selected || (screenshotSurfaceTab?.id === tab.id && isScreenshotSurfaceActive)
            }
            owner={owner}
            windows={toolWindows}
            onClose={() => onCloseTab(tab.id)}
          >
            <ServiceProvider services={services}>
              <ScopedErrorBoundary scope="side-pane-tab">{content()}</ScopedErrorBoundary>
            </ServiceProvider>
          </SidePaneTabSurface>
        );
      };
      nextSurfaces.set(resourceKey, { owner, detached, render, element: render(tab, detached) });
    });
  // 只保留被 native window 持有的呈现树；业务标签仍读取 useAppPanels 的原 workspace 事实。
  for (const [key, cached] of surfaceCache.current) {
    if (!nextSurfaces.has(key) && toolWindows.isDetached(key)) {
      const tabId = cached.element.props.tabId;
      const tab = tabId ? getSidePaneTab?.(toolWindowWorkspaceKey(cached.owner), tabId) : undefined;
      nextSurfaces.set(key, tab ? { ...cached, element: cached.render(tab, true) } : cached);
    }
  }
  surfaceCache.current = nextSurfaces;
  const renderedSurfaces = [...nextSurfaces].map(([key, cached]) =>
    cloneElement(cached.element, {
      key,
      windows: toolWindows,
      currentScopeKey,
      dockTarget: toolWindowWorkspaceKey(cached.owner) === workspaceKey ? dockSlot : null,
    }),
  );
  const executionStatus = executionState ? (
    <div className="flex h-full min-h-0 flex-1 items-center justify-center p-5">
      <div
        role={executionState.error ? "alert" : "status"}
        data-testid={
          executionState.error ? "side-pane-execution-error" : "side-pane-execution-loading"
        }
        className="flex max-w-sm flex-col items-center gap-3 text-center text-ui-base text-foreground-subtle"
      >
        {!executionState.error ? <Spinner aria-hidden="true" role="presentation" /> : null}
        <p>{executionState.error || intl.formatMessage({ id: "sidePane.executionLoading" })}</p>
        {executionState.error && executionState.retry ? (
          <Button variant="outline" size="sm" onClick={executionState.retry}>
            {intl.formatMessage({ id: "common.retry" })}
          </Button>
        ) : null}
      </div>
    </div>
  ) : null;
  const panelContent = (
    <div
      {...toolWindows.dropProps}
      aria-hidden={!isVisible}
      data-workspace-side-frame="true"
      className={cn(
        // 独立外框放在内容层：关闭仍保留 Browser Guest 和 tab 实例，不改变面板持久化边界。
        "h-full overflow-hidden bg-background",
        frameClassName,
      )}
      style={lockedContentStyle}
    >
      <ScopedErrorBoundary
        scope="workspace-side-pane"
        resetKeys={[workspaceKey, visibleActiveTabId]}
        variant="panel"
        className="h-full"
      >
        {/* 计划正文已由会话卡片提供。保留标签栏，让目录失败时仍可切回可读的计划。 */}
        {showExecutionStatusOnly ? (
          <div className="flex h-full min-h-0 flex-col">
            <div
              className={cn(
                "flex h-12 shrink-0 items-center justify-end border-b px-2",
                isDesktop && "[app-region:drag]",
              )}
            >
              {closeSidePaneButton}
            </div>
            {executionStatus}
          </div>
        ) : null}
        {/* 等待执行目录时仍保留隐藏插槽，让原项目浏览器继续接收后台命令。 */}
        {hasRenderedSidePane && sidePaneState ? (
          <>
            {!showExecutionStatusOnly && visibleTabs.length === 0 ? openTabLauncher : null}
            {/* sidePaneState 是 workspace 级 registry，fork/切换任务后可能只剩其他
                任务的 session-scoped tab。此时 registry 非空但 visibleTabs 为空，渲染
                value="" 的空 Tabs 会白屏。这里隐藏但保留 TabsContent 挂载，切回父任务时
                辅助对话草稿和引用不会丢失。 */}
            <div
              className={cn(
                "h-full min-h-0",
                (showExecutionStatusOnly || visibleTabs.length === 0) &&
                  !screenshotSurfaceRequest &&
                  "hidden",
              )}
            >
              <Tabs
                value={visibleActiveTabId}
                onValueChange={onActivateTab}
                className="relative h-full gap-0"
              >
                <SidePaneToolNavigation
                  tabs={visibleTabs}
                  activeTabId={visibleActiveTabId}
                  onActivate={onActivateTab}
                >
                  <TabsList
                    data-testid="side-pane-resource-navigation"
                    style={captionControlsStyle}
                    className={cn(
                      "flex justify-start w-full rounded-none p-0 border-0 border-b border-border/50 bg-transparent shadow-none min-h-9 overflow-hidden",
                      // 独立面板将标签栏移至窗口顶部，需补充窗口拖拽区域；标签和按钮仍处理自身交互。
                      isDesktop &&
                        "[app-region:drag] [&_button]:[app-region:no-drag] [&_[data-side-pane-tab-id]]:[app-region:no-drag]",
                    )}
                  >
                    <div className="flex items-center justify-start flex-1 min-w-0">
                      {/* 与 WorkspaceHeader 的 p-2 对齐，避免切换面板后左右操作区跳动。 */}
                      <div className="flex h-full shrink-0 items-center px-1">
                        {sidePaneTabOverview}
                      </div>
                      <DndContext
                        sensors={tabDragSensors}
                        collisionDetection={closestCenter}
                        onDragStart={handleTabDragStart}
                        onDragEnd={handleTabDragEnd}
                        onDragCancel={handleTabDragCancel}
                      >
                        <div
                          ref={setTabsScrollViewport}
                          data-side-pane-tabs-viewport=""
                          className={cn(
                            "min-w-0 flex-1 overflow-x-auto !scrollbar-hide min-h-9 items-center [container-type:inline-size]",
                            tabsScrollMaskEdges.left &&
                              tabsScrollMaskEdges.right &&
                              "[mask-image:linear-gradient(to_right,transparent_0%,black_16px,black_calc(100%-16px),transparent_100%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0%,black_16px,black_calc(100%-16px),transparent_100%)]",
                            tabsScrollMaskEdges.left &&
                              !tabsScrollMaskEdges.right &&
                              "[mask-image:linear-gradient(to_right,transparent_0%,black_16px,black_100%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0%,black_16px,black_100%)]",
                            !tabsScrollMaskEdges.left &&
                              tabsScrollMaskEdges.right &&
                              "[mask-image:linear-gradient(to_right,black_0%,black_calc(100%-16px),transparent_100%)] [-webkit-mask-image:linear-gradient(to_right,black_0%,black_calc(100%-16px),transparent_100%)]",
                          )}
                        >
                          {/* 当前项优先保留 120px，其余项可收缩至 60px，超过预算再横向滚动。 */}
                          <div
                            ref={setTabsScrollContent}
                            data-side-pane-tabs-content=""
                            className="flex w-full gap-1 py-1"
                          >
                            <SortableContext
                              items={visibleTabs.map((tab) => tab.id)}
                              strategy={horizontalListSortingStrategy}
                            >
                              {visibleTabs.map((tab) => {
                                const title = getSidePaneTabTitle(tab, intl.formatMessage);
                                return (
                                  <SortableSidePaneTabTrigger
                                    key={tab.id}
                                    tab={tab}
                                    title={title}
                                    closeTabLabel={intl.formatMessage(
                                      { id: "sidePane.closeTab" },
                                      { title },
                                    )}
                                    closeTabMenuLabel={intl.formatMessage({
                                      id: "sidePane.closeCurrentTab",
                                    })}
                                    closeOtherTabsLabel={intl.formatMessage({
                                      id: "sidePane.closeOtherTabs",
                                    })}
                                    closeAllTabsLabel={intl.formatMessage({
                                      id: "sidePane.closeAllTabs",
                                    })}
                                    diffBadgeLabel={intl.formatMessage({
                                      id: "diff.title",
                                    })}
                                    isActive={tab.id === visibleActiveTabId}
                                    onActivateTab={onActivateTab}
                                    onCloseTab={onCloseTab}
                                    onCloseOtherTabs={onCloseOtherTabs}
                                    onCloseAllTabs={onCloseAllTabs}
                                    canCloseOtherTabs={visibleTabs.length > 1}
                                  />
                                );
                              })}
                            </SortableContext>
                          </div>
                        </div>
                        <DragOverlay dropAnimation={null}>
                          {draggingTab ? (
                            <SidePaneTabDragOverlay
                              tab={draggingTab}
                              title={getSidePaneTabTitle(draggingTab, intl.formatMessage)}
                              diffBadgeLabel={intl.formatMessage({
                                id: "diff.title",
                              })}
                            />
                          ) : null}
                        </DragOverlay>
                      </DndContext>

                      <div className="ml-auto flex h-full shrink-0 items-center gap-1 px-2">
                        {toolWindows.available &&
                        !executionState &&
                        visibleActiveTabId &&
                        visibleActiveTab?.type !== "selection-side-chat-pending" ? (
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={intl.formatMessage({ id: "sidePane.detachWindow" })}
                            title={intl.formatMessage({ id: "sidePane.detachWindow" })}
                            onClick={() => {
                              void toolWindows.detach(windowKey(visibleActiveTabId));
                            }}
                          >
                            <ExternalLinkIcon className="size-4" />
                          </Button>
                        ) : null}
                        {addTabMenu}
                        {closeSidePaneButton}
                      </div>
                    </div>
                    {/* Expand Panel 按钮按要求先注释保留，相关逻辑已删除。
                <div className="flex h-full shrink-0 items-center pl-1.5 pr-2">
                  <ControlHintTooltip title="" side="bottom" align="end">
                    <Button type="button" variant="ghost" size="icon-sm" aria-label="">
                      Expand Panel
                    </Button>
                  </ControlHintTooltip>
                </div>
                */}
                  </TabsList>
                </SidePaneToolNavigation>

                <div className="relative min-h-0 flex-1 isolate">
                  <div ref={setDockSlot} className="h-full min-h-0" data-side-pane-dock-slot="" />
                  {keepTabsWhileExecutionUnavailable &&
                  visibleActiveTab &&
                  !canShowTabWithoutExecutionWorkspace(visibleActiveTab) ? (
                    <div className="absolute inset-0">{executionStatus}</div>
                  ) : null}
                </div>
              </Tabs>
            </div>
          </>
        ) : hasRenderedSidePane && !showExecutionStatusOnly ? (
          openTabLauncher
        ) : null}
      </ScopedErrorBoundary>
    </div>
  );

  const dockDropTarget =
    toolWindows.dockDragOwner !== null ? (
      <div
        data-testid="side-pane-window-dock-target"
        {...toolWindows.dropProps}
        className="fixed inset-y-12 right-1 z-50 flex w-64 flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-brand bg-accent p-4 text-center text-ui-base text-foreground shadow-md"
      >
        <span className="font-medium">{intl.formatMessage({ id: "sidePane.dockDropHint" })}</span>
        <span className="w-full break-words text-ui-sm text-foreground-subtle">
          {toolWindows.dockDragOwner}
        </span>
      </div>
    ) : null;

  if (!panelLayout.useResizablePanel) {
    return (
      <>
        {/* 兜底路径：面板不在 ResizablePanelGroup 的布局上下文里时，
            继续渲染 ResizablePanel 会让外层 auto 宽度把子级 100% 宽度链路解析成 0px，
            diff / preview 内容就会挂载但不可见；这里改用普通满宽容器承接内容。 */}
        <div
          ref={panelElementRef}
          aria-hidden={!isVisible}
          className={cn(
            "h-full w-full min-w-0 border-l border-border bg-background transition-opacity duration-200 ease-out",
            isVisible || isScreenshotSurfaceActive
              ? "opacity-100"
              : "pointer-events-none opacity-0",
          )}
        >
          {panelContent}
        </div>
        {renderedSurfaces}
        {dockDropTarget}
      </>
    );
  }

  return (
    <>
      {isVisible && !isNarrowWebLayout ? (
        <ResizableHandle
          data-workspace-side-pane-resize-handle="true"
          className={cn(
            // 拖动条占据真实 4px 间距，关闭时随 handle 一起移除，不为隐藏面板保留空隙。
            "aria-[orientation=vertical]:w-1 aria-[orientation=vertical]:translate-x-0 aria-[orientation=vertical]:my-0 aria-[orientation=vertical]:h-full",
            "hover:bg-transparent data-[separator=hover]:bg-transparent data-[separator=active]:bg-transparent focus-visible:bg-transparent",
            "aria-[orientation=vertical]:[mask-image:none] aria-[orientation=vertical]:[-webkit-mask-image:none]",
            "after:pointer-events-none after:absolute after:rounded-full after:bg-foreground-subtlest/50 after:opacity-0 after:transition-opacity after:content-[''] after:inset-y-[var(--workspace-panel-radius,var(--radius-xl))] after:w-0.5",
            "hover:after:opacity-100 data-[separator=hover]:after:opacity-100 data-[separator=active]:after:opacity-100 focus-visible:after:opacity-100",
          )}
        />
      ) : null}
      <ResizablePanel
        id="browser"
        data-workspace-side-pane-panel="true"
        aria-hidden={!isVisible}
        inert={!isVisible && !isScreenshotSurfaceActive ? true : undefined}
        panelRef={panelRef}
        elementRef={panelElementRef}
        onResize={onPanelResize}
        defaultSize={panelLayout.defaultSize}
        minSize={isNarrowWebLayout ? "0px" : panelLayout.minSize}
        maxSize={isNarrowWebLayout ? "100%" : panelLayout.maxSize}
        collapsedSize={panelLayout.collapsedSize}
        // 右侧面板常驻声明成 collapsible 时，拖到最小宽度会被库判定为 collapse。
        // 这里改成只在显式关闭时允许折叠，避免用户只是想拖到最小宽度时面板自动收起。
        collapsible={isDragCollapsible}
        // preview/side pane 收起时没有 ResizableHandle，但库仍会暴露 collapsed panel 边缘拖拽区。
        // 收起后禁用面板 resize target，避免用户绕过显式开关从右侧边缘拖出面板。
        disabled={isResizeDisabled}
        className={cn(
          "!overflow-hidden transition-opacity duration-200 ease-out",
          // 截图期间 panel 仍保持 opacity=1，避免 opacity=0 让 Chromium 丢弃 guest
          // compositor surface；实际 browser surface 已 fixed 到窗口内的低透明合成层，不会露出 tab 栏。
          isVisible || isScreenshotSurfaceActive ? "opacity-100" : "pointer-events-none opacity-0",
        )}
      >
        <WorkspacePanelDrawer
          id={drawerId ?? "workspace-side-pane"}
          enabled={isNarrowWebLayout && isWorkspaceVisible}
          open={isVisible}
          label={intl.formatMessage({ id: "sidePane.panelTitle" })}
          closeLabel={intl.formatMessage({ id: "sidePane.collapse" })}
          onOpenChange={(open) => {
            if (!open) onCloseSidePane?.();
          }}
          triggerRef={drawerTriggerRef}
          fallbackFocusRef={drawerFallbackFocusRef}
          keepInactiveContentInteractive={isScreenshotSurfaceActive}
        >
          {panelContent}
        </WorkspacePanelDrawer>
      </ResizablePanel>
      {renderedSurfaces}
      {dockDropTarget}
    </>
  );
}
