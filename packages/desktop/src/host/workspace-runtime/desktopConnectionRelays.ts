import { ISettingService, IWindowControllerService, type ServiceCollection } from "@lcode/services";
import {
  createProjectPromptSettingsRelay,
  getProviderAccountRelaySource,
} from "@lcode/services/node";
import { buildRemoteWorkspaceIdentity, type RemoteTarget } from "@lcode/shared";

export function desktopConnectionRelays(
  services: ServiceCollection | null | undefined,
  target: RemoteTarget,
) {
  if (!services) return {};
  return {
    providerAccountRelay: getProviderAccountRelaySource(services, target.kind === "ssh"),
    projectPromptSettings: createProjectPromptSettingsRelay(
      services.get(ISettingService),
      buildRemoteWorkspaceIdentity("/", target),
      async (workspace, sessionId) => {
        // 窗口控制器按在线 attachment 解析来源。远端只能为这个窗口实际持有的会话访问组合设置。
        const { items } = await services.get(IWindowControllerService).listTaskList({
          kind: "active",
          sortBy: "updated",
          workspaceScopes: [workspace],
        });
        if (
          !items.some(
            (task) =>
              task.taskId === sessionId &&
              task.sourceAvailability === "online" &&
              task.remoteSessionId &&
              (!workspace.remoteSessionId || workspace.remoteSessionId === task.remoteSessionId) &&
              task.workspacePath === workspace.workspacePath &&
              task.workspaceIdentity === workspace.workspaceIdentity &&
              (task.projectCombinationId ?? task.executionSetRef?.projectId) ===
                (workspace.projectCombinationId ?? workspace.executionSetRef?.projectId),
          )
        )
          throw new Error("Desktop project session scope mismatch");
      },
    ),
  };
}
