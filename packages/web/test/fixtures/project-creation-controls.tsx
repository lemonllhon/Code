import { useState } from "react";
import { ChatEmptyCreateProjectDialog } from "@/features/conversation/components/ChatEmptyCreateProjectDialog.js";
import { ChatEmptyWorkspacePreviewMenu } from "@/features/conversation/components/ChatEmptyState.js";
import { Button } from "@/components/ui/button.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { usePlatform } from "@/shared/hooks/usePlatform.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useRootWorkspaceActions } from "@/features/app-shell/bootstrap/useRootWorkspaceActions.js";
import { useTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";
import type { ProjectMutationRequest, ProjectMutationResult } from "@lcode/shared";

export function createProjectCreationFixture(
  mutate: (request: ProjectMutationRequest) => Promise<ProjectMutationResult>,
) {
  const folders = ["/fixture/frontend", "/fixture/backend"];
  let fail = false;
  let batch: string[] | undefined;
  return {
    selectDirectory: async () => folders.shift() ?? null,
    selectDirectories: async () => {
      if (batch) {
        const result = batch;
        batch = undefined;
        return result;
      }
      const path = folders.shift();
      return path ? [path] : [];
    },
    controls: {
      selectCreationBatch: (paths: string[]) => {
        batch = paths;
      },
      failNextProjectSave: () => {
        fail = true;
      },
      selectCreationFolders: (paths: string[]) => {
        folders.splice(0, folders.length, ...paths);
      },
    },
    mutateProject: async (request: ProjectMutationRequest) => {
      if (fail) {
        fail = false;
        throw new Error("Fixture save failed");
      }
      return mutate(request);
    },
  };
}

export function ProjectCreationControls() {
  const [open, setOpen] = useState(false);
  const services = useBaseWorkspaceServices();
  const platform = usePlatform();
  const { intl } = useLCodeIntl();
  const tabStoreApi = useTabStoreApi();
  const actions = useRootWorkspaceActions({
    intl,
    services,
    platform,
    tabStoreApi,
    addTab: tabStoreApi.getState().addTab,
    activeWorkspacePath: null,
    activeWorkspaceIdentity: null,
    supportsSettings: true,
    allowOpenWorkspace: true,
    preferDirectoryBrowser: false,
    refreshProviderState: async () => {},
    updateAppSettings: async () => {},
    setOAuthError: () => {},
    setUser: () => {},
  });
  Object.assign(globalThis, {
    __projectCreationActions: {
      create: actions.handleCreateLocalProject,
      remove: actions.handleRemoveLocalProject,
    },
  });
  if (new URLSearchParams(location.search).has("composer"))
    return (
      <div className="fixed bottom-4 right-4">
        <ChatEmptyWorkspacePreviewMenu
          workspacePath="/fixture/repo"
          workspaceTabs={[]}
          onCreateLocalProject={actions.handleCreateLocalProject}
          onSelectWorkspace={() => {}}
          onSelectConversationWorkspace={() => {}}
          onConnectRemote={async () => ""}
          onSelectRemoteProject={async () => {}}
          onCancelRemoteProject={async () => {}}
        />
      </div>
    );
  return (
    <div className="fixed bottom-4 right-4">
      <Button onClick={() => setOpen(true)}>
        {intl.formatMessage({ id: "chat.empty.createProject.menu" })}
      </Button>
      <ChatEmptyCreateProjectDialog
        open={open}
        onOpenChange={setOpen}
        onCreate={actions.handleCreateLocalProject}
      />
    </div>
  );
}
