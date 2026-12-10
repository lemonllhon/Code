import { lcodeTaskMetaSchema, type AppSettings } from "@lcode/shared";
import type { WorktreeBinding, IServiceAccessor } from "@lcode/services";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import type { SidebarFixtureTask } from "./worktree-sidebar-menu-service.js";

export function installMemberReuseFixture(
  settings: Partial<AppSettings>,
  tabs: WorkspaceTabState[],
  tasks: SidebarFixtureTask[],
  bindings: WorktreeBinding[],
  services: IServiceAccessor,
) {
  const member = bindings[1]!;
  const source = member.originalWorkspacePath;
  const setService = services.projectExecutionSetService!;
  const list = setService.list;
  setService.list = (request) =>
    request.workspacePath === source && !request.workspaceIdentity
      ? Promise.resolve([])
      : list(request);
  settings.localProjects![0]!.sourceFolderPaths.push(source);
  settings.localProjects!.push({
    id: "standalone",
    name: "Edge standalone",
    primaryFolderPath: source,
    sourceFolderPaths: [source],
  });
  tabs.push({
    id: "standalone",
    kind: "workspace",
    localProjectId: "standalone",
    label: "Edge standalone",
    workspacePath: source,
  });
  // 生产任务列表从 meta_json 经共享 schema 读取，夹具同样经过该边界，不能只传手工对象。
  tasks.push(
    lcodeTaskMetaSchema.parse({
      ...tasks[0]!,
      taskId: "member-chat",
      title: "Member checkout chat",
      workspacePath: source,
      executionBindingId: member.id,
      executionSetMember:
        member.ownerRef?.kind === "executionSet"
          ? {
              executionSetId: member.ownerRef.executionSetId,
              repositoryId: member.ownerRef.repositoryId,
            }
          : undefined,
    }),
  );
}
