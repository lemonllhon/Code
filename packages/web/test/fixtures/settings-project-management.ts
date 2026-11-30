import {
  buildRemoteWorkspaceIdentity,
  type AppSettings,
  type ProjectDefinition,
  type ProjectMutationRequest,
  type ProjectMutationResult,
} from "@lcode/shared";
import { services as base } from "./sidebar-file-tree-service.js";
import { createSidebarProjectCommands } from "./sidebar-project-service.js";

export function createSettingsProjectManagementFixture() {
  const sharedPath = "/fixture/shared-workspace";
  const remoteIdentity = buildRemoteWorkspaceIdentity(sharedPath, {
    kind: "ssh",
    host: "fixture-ssh",
    username: "tester",
  });
  const projects: ProjectDefinition[] = [
    {
      id: "local-shared",
      name: "Shared Workspace",
      primaryFolderPath: sharedPath,
      sourceFolderPaths: [sharedPath, "/fixture/member-only"],
    },
    {
      id: "remote-shared",
      name: "Shared Workspace",
      primaryFolderPath: sharedPath,
      sourceFolderPaths: [sharedPath],
      workspaceIdentity: remoteIdentity,
    },
    {
      id: "archived-workspace",
      name: "Archived Workspace",
      primaryFolderPath: "/fixture/archived",
      sourceFolderPaths: ["/fixture/archived"],
      archivedAt: 1,
    },
    {
      id: "hidden-workspace",
      name: "Hidden Workspace",
      primaryFolderPath: "/fixture/hidden",
      sourceFolderPaths: ["/fixture/hidden"],
      sidebarHiddenAt: 1,
    },
  ];
  const initial: Partial<AppSettings> = {
    localProjects: projects.filter((project) => !project.workspaceIdentity),
    projectDefinitions: { version: 1, projects },
  };
  // 与项目表单共用按修订提交的模拟服务，刷新页面后读取该模拟设置快照。
  const settings: Partial<AppSettings> =
    JSON.parse(localStorage.getItem("sidebar-fixture-projects") ?? "null") ?? initial;
  const calls: Array<{ method: string; params: unknown }> = [];
  const applyProjectCommand = createSidebarProjectCommands(settings, calls);
  let failArchiveFor: string | undefined;
  Object.assign(globalThis, {
    __settingsProjectManagement: {
      projects: () => settings.projectDefinitions?.projects ?? settings.localProjects,
      calls: () => calls.map((entry) => entry.params),
      failNextArchive: (projectId: string) => {
        failArchiveFor = projectId;
      },
    },
  });
  return {
    ...base,
    settingService: {
      ...base.settingService,
      get: async () => ({ ...(await base.settingService.get()), ...settings }),
      mutateProject: async (request: ProjectMutationRequest): Promise<ProjectMutationResult> => {
        if (request.type === "archive" && request.projectId === failArchiveFor) {
          failArchiveFor = undefined;
          calls.push({ method: "project", params: request });
          return { status: "conflict", project: request.project, reason: "Fixture conflict" };
        }
        return applyProjectCommand(request);
      },
    },
    fileService: {
      ...base.fileService,
      stat: async ({ path }) => ({ path, type: "directory" }),
    },
    lcodeTaskService: {
      ...base.lcodeTaskService,
      listTaskList: async () => ({ items: [], total: 0, hasMore: false }),
    },
  };
}
