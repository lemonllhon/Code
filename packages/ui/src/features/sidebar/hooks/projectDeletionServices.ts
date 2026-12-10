import type { IServiceAccessor } from "@lcode/services";
import {
  resolveWorkspaceServices,
  type WorkspaceServiceResolverState,
} from "@/features/app-shell/model/workspaceServiceResolver.js";
import type { WorkspaceProjectMenuTab } from "@/features/sidebar/workspaceProjectMenu.js";
import type { DesktopWorkspaceReconnect } from "@/features/remote-connection/hooks/windowWorkspaceReconnect.js";

export class ProjectDeletionHostUnavailableError extends Error {}

/** 删除只信任当前 identity 绑定；重连前闭包里的 service/sessionId 不能跨 ready ACK 使用。 */
export async function resolveProjectDeletionServices(
  target: Pick<
    WorkspaceProjectMenuTab,
    "workspacePath" | "workspaceIdentity" | "remoteTarget" | "remoteSessionId"
  >,
  base: IServiceAccessor,
  readState: () => WorkspaceServiceResolverState,
  reconnect: DesktopWorkspaceReconnect | undefined,
  unavailableMessage: string,
): Promise<IServiceAccessor> {
  const remote = Boolean(target.workspaceIdentity || target.remoteTarget || target.remoteSessionId);
  if (remote && !target.workspaceIdentity?.trim())
    throw new ProjectDeletionHostUnavailableError(unavailableMessage);
  // 中文依据：旧 sessionId 可能已被释放/换代；完整 identity 优先且不回退同路径本机或另一远端。
  const current = () =>
    resolveWorkspaceServices({ ...target, remoteSessionId: undefined }, base, readState());
  const ready = current();
  if (ready) return ready.services;
  if (!reconnect) throw new ProjectDeletionHostUnavailableError(unavailableMessage);
  try {
    await reconnect(target.workspaceIdentity!, {
      activateWorkspaceAfterReconnect: false,
      showErrorToast: false,
      throwOnFailure: true,
    });
  } catch (cause) {
    const reconnected = current();
    if (reconnected) return reconnected.services;
    // 原因与修复依据：包装远端不可达类型供管理面板识别离线回退时，必须保留底层重连失败原因供侧栏删除明确提示用户。
    const message =
      cause instanceof Error && cause.message.trim() ? cause.message : unavailableMessage;
    throw new ProjectDeletionHostUnavailableError(message, { cause });
  }
  const reconnected = current();
  if (!reconnected) throw new ProjectDeletionHostUnavailableError(unavailableMessage);
  return reconnected.services;
}
