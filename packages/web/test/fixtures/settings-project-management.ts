import {
  buildRemoteWorkspaceIdentity,
  projectMemberWorkspaceIdentity,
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
  const offlinePath = "/fixture/offline-pair";
  const offlineTarget = { kind: "ssh" as const, host: "offline.invalid", username: "tester" };
  const mixedTarget = { ...offlineTarget, host: "mixed.invalid" };
  const offlineIdentity = buildRemoteWorkspaceIdentity(offlinePath, offlineTarget);
  const mixedIdentity = buildRemoteWorkspaceIdentity(offlinePath, mixedTarget);
  const localMixedPath = "/fixture/local-primary";
  const remoteMemberPath = "/fixture/remote-member";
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
    {
      id: "retry-workspace",
      name: "Retry Workspace",
      primaryFolderPath: "/fixture/retry",
      sourceFolderPaths: ["/fixture/retry"],
    },
    {
      id: "stale-workspace",
      name: "Stale Workspace",
      primaryFolderPath: "/fixture/stale",
      sourceFolderPaths: ["/fixture/stale"],
    },
    {
      id: "offline-local-twin",
      name: "Offline Local Twin",
      primaryFolderPath: offlinePath,
      sourceFolderPaths: [offlinePath],
    },
    {
      id: "offline-remote-twin",
      name: "Offline Remote Twin",
      primaryFolderPath: offlinePath,
      sourceFolderPaths: [offlinePath],
      workspaceIdentity: offlineIdentity,
    },
    {
      id: "offline-mixed-twin",
      name: "Offline Mixed Twin",
      primaryFolderPath: offlinePath,
      sourceFolderPaths: [offlinePath],
      workspaceIdentity: mixedIdentity,
      members: [
        { id: "origin", path: offlinePath, role: "", label: "", description: "", enabled: true },
        {
          id: "local-member",
          path: offlinePath,
          role: "",
          label: "Local twin",
          description: "",
          enabled: true,
          source: { kind: "local" },
        },
      ],
    },
    {
      id: "local-primary-mixed",
      name: "Local Primary Mixed",
      primaryFolderPath: localMixedPath,
      sourceFolderPaths: [localMixedPath],
      members: [
        { id: "origin", path: localMixedPath, role: "", label: "", description: "", enabled: true },
        {
          id: "remote-member",
          path: remoteMemberPath,
          role: "",
          label: "Remote member",
          description: "",
          enabled: true,
          source: {
            kind: "remote",
            deviceId: "offline-device",
            workspaceIdentity: buildRemoteWorkspaceIdentity(remoteMemberPath, offlineTarget),
          },
        },
      ],
    },
  ];
  const initial: Partial<AppSettings> = {
    localProjects: projects.filter((project) => !project.workspaceIdentity),
    projectDefinitions: { version: 1, projects },
    recentProjects: [localMixedPath],
    lastWorkspaceSession: [
      { kind: "local", workspacePath: offlinePath, localProjectId: "offline-local-twin" },
      { kind: "local", workspacePath: localMixedPath, workspacePurpose: "conversation" },
      { kind: "local", workspacePath: localMixedPath, localProjectId: "local-primary-mixed" },
      {
        kind: "remote",
        workspacePath: offlinePath,
        workspaceIdentity: offlineIdentity,
        target: offlineTarget,
        lastOpenedAt: 1,
        lastConnectionStatus: "failed",
      },
      {
        kind: "remote",
        workspacePath: offlinePath,
        workspaceIdentity: mixedIdentity,
        target: mixedTarget,
        lastOpenedAt: 1,
        lastConnectionStatus: "failed",
      },
    ],
  };
  // 与项目表单共用按修订提交的模拟服务，刷新页面后读取该模拟设置快照。
  const settings: Partial<AppSettings> =
    JSON.parse(localStorage.getItem("sidebar-fixture-projects") ?? "null") ?? initial;
  const calls: Array<{ method: string; params: unknown }> = [];
  const cleanupCalls: Parameters<typeof base.lcodeTaskService.deleteWorkspaceTasks>[0][] = [];
  const applyProjectCommand = createSidebarProjectCommands(settings, calls);
  let failArchiveFor: string | undefined;
  let failCleanupFor: string | undefined;
  Object.assign(globalThis, {
    __settingsProjectManagement: {
      projects: () => settings.projectDefinitions?.projects ?? settings.localProjects,
      history: () => settings.lastWorkspaceSession,
      recentProjects: () => settings.recentProjects,
      calls: () => calls.map((entry) => entry.params),
      cleanupCalls: () => cleanupCalls,
      failNextArchive: (projectId: string) => {
        failArchiveFor = projectId;
      },
      failNextCleanup: (workspacePath: string) => {
        failCleanupFor = workspacePath;
      },
      replaceProjectInAnotherWindow: async (projectId: string, replacementId: string) => {
        const project = settings.projectDefinitions?.projects.find((item) => item.id === projectId);
        if (!project) throw new Error(`Missing fixture project: ${projectId}`);
        const removed = await applyProjectCommand({
          type: "remove",
          projectId,
          operationId: crypto.randomUUID(),
          expectedRevision: project.revision ?? 0,
        });
        if (removed.status !== "applied") throw new Error("Fixture project removal failed");
        const replaced = await applyProjectCommand({
          type: "save",
          projectId: replacementId,
          operationId: crypto.randomUUID(),
          expectedRevision: null,
          project: { ...project, id: replacementId },
        });
        if (replaced.status !== "applied") throw new Error("Fixture project replacement failed");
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
        if (request.type === "remove") {
          const project = settings.projectDefinitions?.projects.find(
            ({ id }) => id === request.projectId,
          );
          const retainLocalHistory =
            !project?.workspaceIdentity &&
            project?.members?.some((member) => projectMemberWorkspaceIdentity(member));
          if (retainLocalHistory) {
            const { recentProjects, lastWorkspaceSession } = settings;
            const result = await applyProjectCommand(request);
            if (result.status === "applied") {
              // 与 SettingService 一致，混合项目只移除明确绑定其 ID 的复原记录。
              settings.recentProjects = recentProjects;
              settings.lastWorkspaceSession = lastWorkspaceSession?.filter(
                ({ localProjectId }) => localProjectId !== request.projectId,
              );
              localStorage.setItem("sidebar-fixture-projects", JSON.stringify(settings));
            }
            return result;
          }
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
      deleteWorkspaceTasks: async (
        scope: Parameters<typeof base.lcodeTaskService.deleteWorkspaceTasks>[0],
      ) => {
        cleanupCalls.push(scope);
        if (scope.workspacePath === failCleanupFor) {
          failCleanupFor = undefined;
          throw new Error("Fixture cleanup unavailable");
        }
      },
      releaseWorkspacePreparation: async () => {},
    },
  };
}
