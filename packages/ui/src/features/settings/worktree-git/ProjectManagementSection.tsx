import { useState } from "react";
import type { LocalProjectCreateRequest } from "@lcode/shared";
import { ChatEmptyCreateProjectDialog } from "@/features/conversation/components/ChatEmptyCreateProjectDialog.js";
import { SidebarProjectEditor } from "@/features/sidebar/tree/SidebarProjectEditor.js";
import {
  RemoteProjectDevicesProvider,
  useRemoteProjectDevices,
} from "@/features/remote-connection/hooks/useRemoteProjectDevices.js";
import type { SidebarProjectEditorTarget } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import { ProjectManagementPanel } from "@/features/settings/worktree-git/project-management/ProjectManagementPanel.js";

export function ProjectManagementSection({
  onCreateProject,
}: {
  onCreateProject?: (request: LocalProjectCreateRequest) => Promise<void>;
}) {
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<SidebarProjectEditorTarget | null>(null);
  const devices = useRemoteProjectDevices();
  const dialogs = (
    <>
      {onCreateProject && creating ? (
        <ChatEmptyCreateProjectDialog open onOpenChange={setCreating} onCreate={onCreateProject} />
      ) : null}
      {editing ? (
        <SidebarProjectEditor
          key={editing.localProjectId ?? editing.workspaceIdentity ?? editing.workspacePath}
          target={editing}
          onEditProject={(next, expected) =>
            setEditing((current) => (expected && current !== expected ? current : next))
          }
        />
      ) : null}
    </>
  );

  return (
    <>
      <ProjectManagementPanel
        onCreate={onCreateProject ? () => setCreating(true) : undefined}
        onEdit={setEditing}
      />
      {devices ? (
        // 侧栏进入设置时会暂停自己的弹窗，设置内的项目表单仍由当前设置页面承载。
        <RemoteProjectDevicesProvider
          value={{ ...devices, suspended: devices.suspendedWithinSettings ?? false }}
        >
          {dialogs}
        </RemoteProjectDevicesProvider>
      ) : (
        dialogs
      )}
    </>
  );
}
