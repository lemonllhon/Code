import {
  isRemoteWorkspaceIdentity,
  type LCodeConfigOption,
  type LCodeSlashCommand,
} from "@lcode/shared";

/** 远端空白草稿只读取 Host 模型目录；首次发送/打开历史才允许启动执行进程。 */
export function shouldDeferDraftRuntime(
  sessionId: string | null,
  workspaceIdentity?: string,
): boolean {
  return (
    sessionId === null && Boolean(workspaceIdentity && isRemoteWorkspaceIdentity(workspaceIdentity))
  );
}

/**
 * 打开已有历史会话且用户未显式输入 `/` 时，等待该会话首份权威配置快照（`sessionConfig`）到达后再水合工作区斜杠命令目录。
 * 修复原因：原先切换历史会话 0ms 立即发起 `workspace/readPresentation`，在冷启动 CLI 内与 `helloConversationV4` / `subscribeConversationV4`
 * 并发扫描磁盘技能/插件目录（单次 1.2~2.3s），阻塞会话首帧握手。
 */
export function shouldDeferKnownSessionCatalogUntilSnapshot(params: {
  sessionId: string | null;
  hasSessionConfigSnapshot: boolean;
  workspaceCatalogRequested: boolean;
}): boolean {
  return (
    params.sessionId !== null &&
    !params.hasSessionConfigSnapshot &&
    !params.workspaceCatalogRequested
  );
}

export function shouldHydrateWorkspaceCatalog(params: {
  configOptions: readonly LCodeConfigOption[];
  sessionId: string | null;
  slashCommands: readonly LCodeSlashCommand[];
}): boolean {
  const hasModePresentation = params.configOptions.some(
    (option) => option.category === "mode" && option.type === "select",
  );
  // slashCommands 属 workspace identity，已有 session 目录为空或缺少 mode 目录时均需独立水合。
  return params.slashCommands.length === 0 || !hasModePresentation;
}
