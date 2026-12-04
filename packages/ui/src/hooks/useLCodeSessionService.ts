import type { ILCodeSessionService } from "@lcode/services";
import { useServices } from "@/hooks/useServices.js";
import { useWorkspaceServices } from "@/hooks/useWorkspaceServices.js";

export function useLCodeSessionService(
  workspacePath?: string,
  preferredRemoteSessionId?: string | null,
  workspaceIdentity?: string | null,
): ILCodeSessionService {
  // 修复依据：条件分支中交替调用 useWorkspaceServices 与 useServices 违反 React Rules of Hooks，
  // 当 workspacePath 从空变为有效工作区（如设置页从用户作用域切换到工作区）时会直接触发 Hook 数量不匹配崩溃。
  const contextServices = useServices();
  const workspaceServices = useWorkspaceServices(
    workspacePath,
    preferredRemoteSessionId,
    workspaceIdentity,
  );
  return (workspacePath ? workspaceServices : contextServices).lcodeSessionService;
}
