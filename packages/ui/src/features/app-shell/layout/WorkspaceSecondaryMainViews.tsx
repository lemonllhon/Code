import { ScopedErrorBoundary } from "@/shared/components/ErrorBoundary.js";
import { AutomationsMainBreadcrumbFrame } from "@/features/settings/automations/AutomationsMainBreadcrumbFrame.js";
import {
  AutomationsSection,
  AUTOMATIONS_TOAST_ANCHOR_ID,
} from "@/features/settings/automations/AutomationsSection.js";
import { PluginStorePage } from "@/features/settings/plugins-mcp/PluginStorePage.js";
import { TeamChatMainPanel } from "@/features/team-chat/TeamChatMainPanel.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { CreateTaskRequest, WorkspaceMainView, WorkspaceShellLayoutProps } from "./types.js";
import type {
  SavedWorkflowLaunchTarget,
  SavedWorkflowsOpenArtifactParams,
  SavedWorkflowsOpenRunParams,
} from "@/features/settings/automations/saved-workflows/SavedWorkflowsSection.js";

export function WorkspaceSecondaryMainViews({
  workspaceMainView,
  isDesktop,
  workspaceAbsPath,
  workspaceIdentity,
  workspaceOnlyResetKeys,
  workspaceTabs,
  openAutomationId,
  openAutomationTab,
  onOpenAutomationConsumed,
  pluginStoreOpenVersion,
  openTeamRoomId,
  onActiveTeamRoomIdChange,
  onCreateAutomationInChat,
  onNavigateToLaunchedRun,
  onOpenWorkflowRun,
  onOpenWorkflowArtifact,
  onSelectSession,
  onCreateTaskInChat,
  onManageInstalledPlugins,
}: {
  workspaceMainView: Exclude<WorkspaceMainView, "chat">;
  isDesktop: boolean;
  workspaceAbsPath: string;
  workspaceIdentity?: string;
  workspaceOnlyResetKeys: readonly string[];
  workspaceTabs: WorkspaceShellLayoutProps["workspaceTabs"];
  openAutomationId: string | null;
  openAutomationTab: WorkspaceShellLayoutProps["openAutomationTab"];
  onOpenAutomationConsumed: () => void;
  pluginStoreOpenVersion: number;
  openTeamRoomId: string | null;
  onActiveTeamRoomIdChange: (roomId: string | null) => void;
  onCreateAutomationInChat: (prompt: string) => void;
  onNavigateToLaunchedRun: (target: SavedWorkflowLaunchTarget, sessionId: string) => void;
  onOpenWorkflowRun: (params: SavedWorkflowsOpenRunParams) => void;
  onOpenWorkflowArtifact: (params: SavedWorkflowsOpenArtifactParams) => void;
  onSelectSession: (target: {
    sessionId: string;
    workspacePath: string;
    workspaceIdentity?: string;
  }) => void;
  onCreateTaskInChat: (request?: CreateTaskRequest) => void;
  onManageInstalledPlugins: () => void;
}) {
  const { intl } = useLCodeIntl();

  if (workspaceMainView === "team-chat") {
    return (
      <TeamChatMainPanel
        isDesktop={isDesktop}
        workspaceTabs={workspaceTabs}
        openTeamRoomId={openTeamRoomId}
        onActiveTeamRoomIdChange={onActiveTeamRoomIdChange}
      />
    );
  }

  if (workspaceMainView === "plugin-store") {
    return (
      <main className="flex h-full min-h-0 flex-1 flex-col bg-background">
        <AutomationsMainBreadcrumbFrame
          isDesktop={isDesktop}
          sectionLabel={intl.formatMessage({ id: "workspace.openPluginsSettings" })}
          ariaLabel={intl.formatMessage({ id: "settings.breadcrumbLabel" })}
        >
          <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
            <div className="mx-auto flex w-full max-w-4xl flex-col px-4 py-4 md:px-6 md:py-6">
              <PluginStorePage
                key={`plugin-store:${pluginStoreOpenVersion}`}
                workspacePath={workspaceAbsPath}
                workspaceIdentity={workspaceIdentity}
                onCreateTask={onCreateTaskInChat}
                onManageInstalled={onManageInstalledPlugins}
              />
            </div>
          </div>
        </AutomationsMainBreadcrumbFrame>
      </main>
    );
  }

  return (
    <main
      id={AUTOMATIONS_TOAST_ANCHOR_ID}
      className="flex h-full min-h-0 flex-1 flex-col bg-background"
    >
      <AutomationsMainBreadcrumbFrame
        isDesktop={isDesktop}
        sectionLabel={intl.formatMessage({ id: "settings.automations.title" })}
        ariaLabel={intl.formatMessage({ id: "automations.breadcrumbLabel" })}
      >
        <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
          <ScopedErrorBoundary
            scope="automations-main"
            resetKeys={[...workspaceOnlyResetKeys]}
            variant="panel"
            className="min-h-full"
          >
            <div className="mx-auto flex w-full max-w-5xl flex-col px-4 py-4 md:px-6 md:py-6">
              <AutomationsSection
                workspacePath={workspaceAbsPath}
                workspaceIdentity={workspaceIdentity}
                onCreateViaChat={onCreateAutomationInChat}
                onNavigateToLaunchedRun={onNavigateToLaunchedRun}
                onOpenWorkflowRun={onOpenWorkflowRun}
                onOpenWorkflowArtifact={onOpenWorkflowArtifact}
                openAutomationId={openAutomationId}
                openAutomationTab={openAutomationTab}
                onOpenAutomationConsumed={onOpenAutomationConsumed}
                onOpenSession={onSelectSession}
              />
            </div>
          </ScopedErrorBoundary>
        </div>
      </AutomationsMainBreadcrumbFrame>
    </main>
  );
}
