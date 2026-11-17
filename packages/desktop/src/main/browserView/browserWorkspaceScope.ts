import type { LCodeBrowserExecuteParams } from "@lcode/shared";

type BrowserWorkspaceScope = Pick<
  LCodeBrowserExecuteParams,
  "workspaceKey" | "workspacePath" | "workspaceIdentity" | "sessionId"
>;

export function resolveBrowserOwnerWorkspaceKey(scope: BrowserWorkspaceScope): string {
  // Broker 的显式 key 属于原项目；execution identity 覆盖它会让远程 worktree 的 webview 无法挂载。
  return (
    scope.workspaceKey || scope.workspaceIdentity?.trim() || scope.workspacePath || scope.sessionId
  );
}
