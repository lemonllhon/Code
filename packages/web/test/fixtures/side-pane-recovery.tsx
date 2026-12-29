/* eslint-disable max-lines -- 侧栏恢复夹具共用同一次会话投影，以便覆盖真实的标签与工作区切换。 */
import { applyTheme } from "@/styles/useTheme.js";
import { THEME_OPTIONS } from "@/styles/themeConfig.js";
import { pendingCommandRegistry } from "@/features/conversation/transport/pendingCommandRegistry.js";
import { publishSelectionSideChatCreation } from "@/features/conversation/model/selectionSideChatCreation.js";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { IBroadcastService, IServiceAccessor } from "@lcode/services";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { StoreProvider } from "@/shared/store/StoreProvider.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
import { useRemoteWorkspaceSessionStore } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { useWorkspaceGitState } from "@/features/git/hooks/useWorkspaceGitState.js";
import { useAppPanels } from "@/features/app-shell/hooks/useAppPanels.js";
import { useNarrowWebLayout } from "@/shared/hooks/useNarrowWebLayout.js";
import { WorkspaceHeaderActionSection } from "@/features/app-shell/header/WorkspaceHeaderActionSection.js";
import { AnimatedSidePanePanel } from "@/features/app-shell/side-pane/AnimatedSidePanePanel.js";
import { useTaskSidePaneMemoryBridge } from "@/features/app-shell/side-pane/useTaskSidePaneMemoryBridge.js";
import {
  WorkspaceBodyPanelGroup,
  WorkspaceShellSurface,
} from "@/features/app-shell/layout/WorkspaceShellSurface.js";
import { ResizablePanel } from "@/components/ui/resizable.js";
import {
  worksetPreviewFixture,
  WorksetPreviewLinks,
  fixtureExecutionProps,
} from "./side-pane-workset-preview.js";
import { ToolCallBlock } from "@/features/tool-calls/ToolCallBlocks.js";
import { useAnimatedResizablePanel } from "@/features/app-shell/side-pane/useAnimatedResizablePanel.js";
import { acquireWorkspaceConnection } from "@/features/conversation/transport/workspaceConnectionRegistry.js";
import { toolCallRowToLegacyNode } from "@/features/conversation/timeline/toolCallRowAdapter.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";
import {
  services as base,
  metrics,
  origin,
  sidePanePlanAttachment,
  sidePanePlanRow,
} from "./git-session-refresh-runtime.js";
import { platform as basePlatform } from "./git-backup-platform.js";
import "@lcode/ui/styles.css";
const query = new URLSearchParams(location.search);
const planAttachmentId = query.has("plan-detail-attachment") ? "fixture-plan-attachment" : null;
const planCard = toolCallRowToLegacyNode(sidePanePlanRow("Full plan from card"));
const browserGuestFixture = query.has("browser-guest");
const platform = browserGuestFixture
  ? {
      ...basePlatform,
      ...(
        await import("../../../desktop/src/renderer/src/platform/desktopBrowserPlatformBridge.js")
      ).desktopBrowserPlatformBridge,
      openToolWindow: (
        await import("../../../desktop/src/renderer/src/platform/desktopToolWindow.js")
      ).openDesktopToolWindow,
      onBrowserViewScreenshotSurfacePrepare: window.lcode.onBrowserViewScreenshotSurfacePrepare,
      onBrowserViewScreenshotSurfaceRelease: window.lcode.onBrowserViewScreenshotSurfaceRelease,
      browserViewScreenshotSurfaceReady: window.lcode.browserViewScreenshotSurfaceReady,
    }
  : basePlatform;
const { readSession, reads, services: worksetServices } = worksetPreviewFixture(origin, base);
const noop = () => {};
let warm = false;
let failRead = query.has("fail-read");
let failSubscribe = query.has("fail-subscribe");
let release: (() => void) | undefined;
let earlyReads = 0;
let subscribeAttempts = 0;
let closedSideSessions = 0;
const planAttachmentParents: string[] = [];
const resizeFixture = query.has("resize-preview") ? await import("./mobile-layout-data.js") : null;
const terminalResizes: number[] = [];
const previewFiles = new Map<string, { dataBase64: string; mediaType: string }>();
async function readPreview({ path }: { path: string }) {
  const file = previewFiles.get(path);
  if (!file) throw new Error("Missing resize fixture " + path);
  reads.push(path);
  return { ...file, path, totalBytes: atob(file.dataBase64).length };
}
const services: IServiceAccessor = {
  ...base,
  ...(resizeFixture
    ? {
        terminalService: {
          ...resizeFixture.services.terminalService,
          resize: async ({ cols }: { cols: number }) => {
            terminalResizes.push(cols);
          },
        },
        fileService: {
          ...base.fileService,
          stat: async ({ path }: { path: string }) => ({ type: "file" as const, path }),
          readMediaPreview: readPreview,
          readBinaryPreview: readPreview,
        },
        mediaPreviewService: {
          prepare: async ({ path }: { path: string }) => {
            const file = await readPreview({ path });
            return { ...file, kind: "inline" as const, size: file.totalBytes };
          },
        },
      }
    : {}),
  ...(query.has("workset-preview") ? worksetServices : {}),
  clientConfigService: { getSnapshot: async () => ({ pluginStoreOrder: null }) },
  lcodeTaskService: {
    getTaskMeta: async ({ taskId }) => ({ taskId }),
  } as IServiceAccessor["lcodeTaskService"],
  subagentsService: {
    list: async () => ({
      agents: [],
      userAgents: [],
      pluginAgents: [],
      capability: { userScopeAvailable: false },
    }),
  } as IServiceAccessor["subagentsService"],
  lcodeSessionService: {
    ...base.lcodeSessionService,
    closeSession: async () => {
      closedSideSessions++;
    },
    readSession: async (params) => {
      if (!warm) {
        earlyReads++;
        throw new Error("Session is not active: fixture-session");
      }
      if (failRead) throw new Error("fixture execution read failed");
      return query.has("workset-preview")
        ? readSession()
        : base.lcodeSessionService.readSession(params);
    },
  },
  lcodeAgentService: {
    ...base.lcodeAgentService,
    subscribeConversationV4: async (params) => {
      subscribeAttempts++;
      if (failSubscribe) throw new Error("fixture subscription failed");
      if (!warm)
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return base.lcodeAgentService.subscribeConversationV4(params);
    },
  },
};
useRemoteWorkspaceSessionStore.getState().registerBaseServices(services);
const broadcast = { send: async () => {}, onMessage: () => noop } as IBroadcastService;
function Fixture() {
  const [task, setTask] = useState("parent");
  const [refresh, setRefresh] = useState(0);
  // Agent 导航后需要同步已提交地址，才能和正式工作区一样显示实际网页并接收焦点。
  const { browserRestoreUrls, handleBrowserUrlChange } = useTaskSidePaneMemoryBridge({
    activeTaskId: task,
    gitSelectedSourceId: "unstaged",
    setGitSelectedSourceId: noop,
    workspaceAbsPath: origin,
  });
  const narrow = useNarrowWebLayout(false);
  const panels = useAppPanels({
    workspaceAbsPath: origin,
    activeTaskId: task,
    sidePaneOwnerId: task,
    isDesktop: browserGuestFixture,
    isNarrowWebLayout: narrow,
    defaultWhiteboardNamePrefix: "Fixture",
    platform,
  });
  const { execution, gitState } = useWorkspaceGitState({
    workspacePath: origin,
    sessionId: task,
    gitRefreshToken: refresh,
    includeExtendedData: false,
    livePanelVisible: false,
    autoRefreshEnabled: false,
    onAutoRefresh: noop,
  });
  const open = !panels.isSidePaneCollapsed;
  const openPlan = (id: string) =>
    panels.handleOpenPlanDetail({
      workspacePath: origin,
      parentSessionId: task,
      toolCallId: `plan-${id}`,
      markdown: `# Plan ${id}\n\nFull plan body ${id}`,
    });
  const side = useAnimatedResizablePanel({
    open,
    expandedSize: "45%",
    rememberExpandedSize: true,
    resizeOnInitialVisibleMount: false,
    resizeEnabled: !narrow,
  });
  // 模拟聊天持有的同一连接/会话租约；它与执行目录观察必须共享一次冷恢复。
  useEffect(() => {
    const connection = acquireWorkspaceConnection(
      { workspacePath: origin },
      services.lcodeAgentService,
    );
    const session = connection.layer.acquire(task);
    return () => {
      session.release();
      connection.release();
    };
  }, [task]);
  Object.assign(window, {
    __sideRecovery: {
      ready: () => {
        warm = true;
        release?.();
        release = undefined;
      },
      repair: () => {
        warm = true;
        failRead = false;
        failSubscribe = false;
      },
      failRead: () => {
        failRead = true;
        useWorktreeLifecycleStore.getState().invalidate(origin);
      },
      switchTask: setTask,
      collapse: () => panels.setIsSidePaneCollapsed(true),
      openGit: panels.handleOpenGit,
      registerPlanAttachment: () => {
        if (!planAttachmentId) return;
        useRemoteWorkspaceSessionStore
          .getState()
          .registerSession(sidePanePlanAttachment(planAttachmentId, planAttachmentParents));
      },
      unregisterPlanAttachment: () => {
        if (planAttachmentId)
          useRemoteWorkspaceSessionStore.getState().unregisterSession(planAttachmentId);
      },
      toggle: panels.handleToggleSidePaneCollapse,
      refresh: () => setRefresh((value) => value + 1),
      themes: THEME_OPTIONS.map((theme) => theme.id),
      theme: applyTheme,
      openPreview: panels.handleOpenCodeViewer,
      previewFiles,
      openTerminal: panels.handleOpenTerminalTab,
      terminalCounters: resizeFixture?.counters,
      terminalResizes,
      openFile: (path: string) =>
        panels.handleOpenCodeViewer({
          type: "text",
          title: "fixture.txt",
          path,
          content: "Preview content",
          language: "text",
        }),
      closeSide: (id: string) => panels.handleCloseSidePaneTab(`side-chat-create:${id}`),
      settleSide: (id: string) => pendingCommandRegistry.settle(task, id),
      close: panels.handleCloseSidePane,
      createSide: (id: string) =>
        pendingCommandRegistry.record(
          {
            commandId: id,
            clientId: "fixture",
            sessionId: task,
            issuedAt: Date.now(),
            type: "createSelectionSideSession",
            payload: {},
          },
          { workspace: { workspacePath: origin } },
        ),
      uncertainSide: (id: string) => pendingCommandRegistry.markCreationUnconfirmed(task, id),
      resolveSide: (id: string) =>
        pendingCommandRegistry.applyAck(
          {
            commandId: id,
            clientId: "fixture",
            sessionId: task,
            issuedAt: Date.now(),
            type: "createSelectionSideSession",
            payload: {},
          },
          {
            commandId: id,
            status: "accepted",
            revisionAtDecision: 0,
            result: { type: "createSelectionSideSession", sessionId: "child-fixture" },
          },
        ),
      failSide: (id: string) =>
        publishSelectionSideChatCreation({
          workspacePath: origin,
          parentSessionId: task,
          commandId: id,
          status: "failed",
          firstInput: false,
        }),
      metrics: () => ({
        ...metrics,
        subscribeAttempts,
        planAttachmentParents,
        closedSideSessions,
        earlyReads,
        task,
        open,
        pending: execution.pending,
        error: execution.error ?? null,
        path: execution.workspace?.workspacePath,
        reads: [...reads],
        tabs: panels.sidePaneState?.tabs.map((tab) => ({
          id: tab.id,
          type: tab.type,
          parent: "parentSessionId" in tab ? tab.parentSessionId : undefined,
        })),
        activeTab: panels.sidePaneState?.activeTabId,
      }),
    },
  });
  return (
    <WorkspaceShellSurface
      isNarrowWebLayout={narrow}
      isNativeDesktop={false}
      style={{ height: "100dvh" }}
    >
      <WorkspaceBodyPanelGroup isNarrowWebLayout={narrow}>
        <ResizablePanel id="conversation-column" minSize="35%">
          <header className="flex justify-end border-b p-2" data-testid="recovery-header">
            <WorkspaceHeaderActionSection
              variant="draft"
              workspaceAbsPath={origin}
              isDesktop={false}
              isTerminalOpen={false}
              isSidePaneOpen={open}
              isSidePaneReady={Boolean(execution.workspace)}
              isNarrowWebLayout={narrow}
              onToggleTerminal={noop}
              onToggleSidePane={panels.handleToggleSidePaneCollapse}
              simplifyForNarrowRemote
            />
          </header>
          <WorksetPreviewLinks origin={origin} task={task} open={panels.handleOpenCodeViewer} />
          <button
            className="m-4"
            onClick={() =>
              panels.handleOpenCodeViewer({
                type: "text",
                title: "fixture.txt",
                content: "Preview content",
                language: "text",
              })
            }
          >
            打开
          </button>
          <button className="m-4" onClick={panels.handleOpenGit}>
            审查
          </button>
          {query.has("plan-card") ? (
            <ToolCallBlock
              toolCallNode={planCard}
              workspacePath={origin}
              onOpenPlanDetail={(request) =>
                panels.handleOpenPlanDetail({
                  ...request,
                  parentSessionId: task,
                  workspacePath: origin,
                  ...(planAttachmentId ? { remoteSessionId: planAttachmentId } : {}),
                })
              }
            />
          ) : null}
          <button
            className="m-4"
            onClick={() => {
              for (const id of ["A", "B"]) openPlan(id);
            }}
          >
            打开计划 A 和 B
          </button>
          <button
            className="m-4"
            onClick={() => {
              panels.handleOpenGit();
              openPlan("A");
            }}
          >
            打开 Git 和计划
          </button>
        </ResizablePanel>
        <AnimatedSidePanePanel
          services={services}
          isDesktop={browserGuestFixture}
          isVisible={narrow ? open : side.isVisible}
          isNarrowWebLayout={narrow}
          sidePaneState={panels.sidePaneState}
          {...fixtureExecutionProps(execution)}
          recentClosedSidePaneTabs={panels.recentClosedSidePaneTabs}
          isBrowserOpen={false}
          supportsEmbeddedBrowser={browserGuestFixture}
          ownerWorkspaceKey={origin}
          ownerWorkspacePath={origin}
          workspaceAbsPath={execution.workspace?.workspacePath ?? origin}
          activeTaskId={task}
          sidePaneOwnerId={task}
          gitState={gitState}
          activeGitSourceId="unstaged"
          panelRef={side.panelRef}
          panelElementRef={side.panelElementRef}
          onPanelResize={side.onPanelResize}
          browserNavigationRequest={null}
          browserRestoreUrls={browserRestoreUrls}
          fileChangeFindActiveIndex={0}
          fileChangeFindNavigationRequestId={0}
          fileChangeFindQuery=""
          onFileChangeFindMatchCountChange={noop}
          onCloseCodeViewer={panels.handleCloseCodeViewer}
          onCloseGit={panels.handleCloseGit}
          onActivateTab={panels.handleActivateSidePaneTab}
          onReorderTab={panels.handleReorderSidePaneTab}
          onCloseTab={panels.handleCloseSidePaneTab}
          onCloseOtherTabs={panels.handleCloseOtherSidePaneTabs}
          onCloseAllTabs={panels.handleCloseAllSidePaneTabs}
          onReopenClosedTab={panels.handleReopenClosedSidePaneTab}
          onOpenBrowserTab={noop}
          onOpenWhiteboard={noop}
          onOpenDeveloperTools={noop}
          onOpenTerminalTab={noop}
          onOpenReviewTab={panels.handleOpenGit}
          onOpenSelectionSideConversation={noop}
          onOpenBrowserUrl={noop}
          onOpenCodeViewer={panels.handleOpenCodeViewer}
          onOpenSubagentSession={noop}
          onRefreshGit={noop}
          onBrowserNavigationRequestHandled={noop}
          onBrowserUrlChange={handleBrowserUrlChange}
          onBrowserPageMetadataChange={noop}
          onSelectGitSource={noop}
          onCloseSidePane={panels.handleCloseSidePane}
        />
      </WorkspaceBodyPanelGroup>
    </WorkspaceShellSurface>
  );
}
createRoot(document.getElementById("root")!).render(
  <PlatformProvider platform={platform}>
    <ServiceProvider services={services}>
      <StoreProvider broadcastService={broadcast}>
        <TabStoreProvider>
          <LCodeIntlProvider initialLocale={query.has("english") ? "en-US" : "zh-CN"}>
            <TooltipProvider>
              <Fixture />
            </TooltipProvider>
          </LCodeIntlProvider>
        </TabStoreProvider>
      </StoreProvider>
    </ServiceProvider>
  </PlatformProvider>,
);
