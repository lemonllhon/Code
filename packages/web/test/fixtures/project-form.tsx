import { MixedProjectDevicesFixture } from "./mixed-project-devices.js";
import { MixedProjectMenuFixture } from "./mixed-project-menu.js";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { AppSettings, SidebarOrganization } from "@lcode/shared";
import type { ISidebarOrganizationService } from "@lcode/services";
import { WorkspaceSidebar } from "@/features/sidebar/WorkspaceSidebar.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { TabStoreProvider, useTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";
import { StoreProvider, useLCodeStore } from "@/shared/store/StoreProvider.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ConfirmDialogHost } from "@/shared/components/ConfirmDialog.js";
import { platform } from "./git-backup-platform.js";
import { services as defaults } from "./sidebar-file-tree-service.js";
import { createSidebarProjectCommands } from "./sidebar-project-service.js";
import {
  ProjectCreationControls,
  createProjectCreationFixture,
} from "./project-creation-controls.js";
import "@/styles/index.css";
import { usePromptEditorDragState } from "@/features/composer/editor/usePromptEditorDragState.js";
import { createProjectGitFixture } from "./project-git-service.js";
import { gitManagementService } from "./git-management-service.js";
import { projectMemberWorktreeFixture } from "./project-member-worktree-service.js";

const params = new URLSearchParams(location.search);
const settings: Partial<AppSettings> = JSON.parse(
  localStorage.getItem("sidebar-fixture-projects") || "null",
) ?? {
  localProjects: [
    {
      id: "initial",
      name: "网站项目",
      primaryFolderPath: "/fixture/repo",
      sourceFolderPaths: ["/fixture/repo"],
    },
  ],
};
const calls: Array<{ method: string; params: unknown }> = [];
const dragCalls = { react: 0, document: 0 };
document.addEventListener("drop", () => {
  dragCalls.document++;
});
const creation = createProjectCreationFixture(createSidebarProjectCommands(settings, calls));
let grouping: SidebarOrganization = {
  version: 1,
  revision: 0,
  sections: [{ id: "tools", title: "工具", entries: [] }],
  rootOrders: [],
  importedSources: [],
};
let groupConflict = false;
let failGitFolderAdd = false;
const groupingService: ISidebarOrganizationService = {
  getSnapshot: async () => structuredClone(grouping),
  getOperationReceipt: async () => null,
  onDidChange: () => ({ dispose() {} }),
  apply: async (request) => {
    calls.push({ method: "group", params: request });
    if (groupConflict) {
      groupConflict = false;
      return { status: "conflict", snapshot: structuredClone(grouping) };
    }
    for (const mutation of request.mutations)
      if (mutation.type === "move") {
        const section = grouping.sections.find((s) => s.id === mutation.sectionId);
        if (section) section.entries = mutation.entries;
      }
    grouping = { ...grouping, revision: grouping.revision + 1 };
    return { status: "applied", snapshot: structuredClone(grouping) };
  },
};
const services = {
  ...defaults,
  gitService: { ...defaults.gitService, ...createProjectGitFixture(calls) },
  ...(params.has("memberWorktree") ? projectMemberWorktreeFixture(defaults) : {}),
  gitManagementService,
  sidebarOrganizationService: params.has("registration")
    ? groupingService
    : defaults.sidebarOrganizationService,
  settingService: {
    ...defaults.settingService,
    get: async () => ({ ...(await defaults.settingService.get()), ...settings }),
    mutateProject: creation.mutateProject,
  },
  fileService: {
    ...defaults.fileService,
    stat: async ({ path }: { path: string }) => {
      if (failGitFolderAdd && path.includes("cloned")) {
        failGitFolderAdd = false;
        throw new Error("fixture-folder-unavailable");
      }
      return {
        path,
        type: path.endsWith(".txt") ? ("file" as const) : ("directory" as const),
      };
    },
  },
};
Object.assign(globalThis, {
  __sidebarOrganization: {
    settings: () => settings,
    dragCalls,
    ...creation.controls,
    calls: () => calls,
    failNextGitFolderAdd: () => {
      failGitFolderAdd = true;
    },
    grouping: () => grouping,
    failNextGroup: () => {
      groupConflict = true;
    },
  },
});
const theme = params.get("theme") || "zai-dark";
document.documentElement.classList.toggle("dark", theme === "zai-dark");
document.documentElement.classList.add(`theme-${theme}`);
const noop = () => {};
function Fixture() {
  const api = useTabStoreApi();
  const [ready, setReady] = useState(false);
  const setTheme = useLCodeStore((state) => state.setTheme);
  const drag = usePromptEditorDragState({
    enableWorkspaceFileDrop: true,
    enableExternalFileDrop: true,
  });
  useEffect(() => {
    setTheme(theme as never);
    const tabs = (settings.localProjects ?? []).map((project) => ({
      id: project.id,
      kind: "workspace" as const,
      workspacePath: project.primaryFolderPath,
      localProjectId: project.id,
      label: project.name,
    }));
    api.setState({ tabs, activeTabId: tabs[0]?.id, activeWorkspacePath: tabs[0]?.workspacePath });
    setReady(true);
  }, [api, setTheme]);
  if (params.has("mixedMenu")) return <MixedProjectMenuFixture />;
  if (params.has("registration"))
    return (
      <main>
        <ProjectCreationControls />
      </main>
    );
  return (
    <main
      className="flex h-dvh bg-background text-foreground"
      onDragOver={() => {
        dragCalls.react++;
      }}
      onDrop={() => {
        dragCalls.react++;
      }}
    >
      <output className="fixed right-4 top-4" data-testid="background-drag-state">
        {drag.externalFileDragging ? "active" : "inactive"}
      </output>
      <ProjectCreationControls />
      <div className="w-80 max-w-full bg-sidebar">
        {ready ? (
          <WorkspaceSidebar
            workspacePath="/fixture/repo"
            theme={theme as never}
            onSelectTask={noop}
            onStartDraftInWorkspace={noop}
            onCreateTask={noop}
            onCreateConversationTask={noop}
            onOpenFolderFromWorkspaceMenu={noop}
            onConnectRemote={async () => "fixture-session"}
            onSelectRemoteProject={async () => {}}
            onCancelRemoteProject={async () => {}}
            onReconnectRemoteWorkspace={async () => {}}
            onOpenRemoteWorkspace={noop}
            reconnectingRemoteWorkspaceKeys={[]}
            remoteWorkspaceErrorByWorkspaceKey={{}}
            onOpenCommandCenter={noop}
            hideTopSpacer
          />
        ) : null}
      </div>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <PlatformProvider
    platform={{
      ...platform,
      canSelectFilePath: true,
      selectDirectory: creation.selectDirectory,
      selectDirectories: creation.selectDirectories,
      getPathForFile: (file) => (file instanceof File ? `/fixture/${file.name}` : ""),
    }}
  >
    <ServiceProvider services={services}>
      <StoreProvider broadcastService={services.broadcastService}>
        <TabStoreProvider>
          <LCodeIntlProvider initialLocale={params.has("english") ? "en-US" : "zh-CN"}>
            <TooltipProvider>
              {params.has("mixed") ? (
                <MixedProjectDevicesFixture services={services as never}>
                  <Fixture />
                </MixedProjectDevicesFixture>
              ) : (
                <Fixture />
              )}
              <ConfirmDialogHost />
            </TooltipProvider>
          </LCodeIntlProvider>
        </TabStoreProvider>
      </StoreProvider>
    </ServiceProvider>
  </PlatformProvider>,
);
