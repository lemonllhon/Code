import {
  refreshBranchAwareBuiltInTools,
  resolveRuntimeLspEnabled,
} from "./embedded-search-branch.js";
import { formatProjectContextSnapshot, projectContextSnapshotSchema } from "@lcode/shared";
import type { TurnInputIntentMetadata } from "@lcode/contracts";
import type { TraceContext } from "@lcode/contracts";
import type { RuntimeMessageEntry } from "../../agent/message-history-types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { prepareProjectFilesystemMcp } from "./project-filesystem-mcp.js";

function latestProjectScopeText(entries: readonly RuntimeMessageEntry[]): string | undefined {
  const latest = entries.findLast((entry) => entry.metadata?.source === "project_scope");
  if (!latest || latest.kind === "attachment") return undefined;
  return typeof latest.message.content === "string" ? latest.message.content : undefined;
}

function clearProjectScopeEntries(runtime: AgentRuntimeInternal): boolean {
  const entries = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  if (!entries.some((entry) => entry.metadata?.source === "project_scope")) return false;
  runtime.messageHistory.replaceMessages(
    entries.filter((entry) => entry.metadata?.source !== "project_scope"),
  );
  return true;
}

/** 原生工具只使用 admission 固定的范围，历史 workspaceRoot 与本轮默认 cwd 分离。 */
export async function prepareTurnProjectContext(
  runtime: AgentRuntimeInternal,
  intent: Pick<TurnInputIntentMetadata, "projectContext"> | undefined,
  signal: AbortSignal,
  traceContext?: TraceContext,
  options?: { preserveCurrentScope?: boolean },
): Promise<void> {
  signal.throwIfAborted();
  // 后台/子智能体消息不是新用户准入；清空范围会让同一会话续跑失去目录路由。
  // 只保留当前 Runtime 已接受的范围，冷恢复历史和通知文本均不能授予新能力。
  if (options?.preserveCurrentScope && !intent?.projectContext && runtime.projectContextForTools)
    return;
  const localLsp = options?.preserveCurrentScope ? undefined : runtime.lspPort;
  if (localLsp?.refresh) {
    await localLsp.refresh();
    signal.throwIfAborted();
  }
  const previousScopeText = latestProjectScopeText(
    runtime.messageHistory.borrowReadOnlyRuntimeEntries(),
  );
  const previousRouting = Boolean(runtime.projectContextForTools);
  runtime.projectContextForTools = undefined;
  runtime.projectLspAvailable = undefined;
  const inherited = intent?.projectContext ?? runtime.inheritedProjectContext;
  // 普通会话没有项目快照，也必须刷新已缓存的工具；查询可能先于这一轮更新过端口。
  if (
    runtime.registry &&
    (previousRouting ||
      (localLsp?.refresh &&
        !inherited &&
        runtime.registry.has("LSP") !== resolveRuntimeLspEnabled(runtime)))
  )
    refreshBranchAwareBuiltInTools(runtime);
  if (!inherited) {
    if (clearProjectScopeEntries(runtime) && traceContext)
      await prepareProjectFilesystemMcp(runtime, undefined, traceContext);
    return;
  }
  let snapshot: ReturnType<typeof projectContextSnapshotSchema.parse>;
  try {
    snapshot = projectContextSnapshotSchema.parse(inherited);
    if (!runtime.fileSystemPort)
      throw new Error("Project context requires the filesystem capability");
    for (const member of snapshot.members) {
      if (member.routeToken) continue;
      if (signal.aborted) throw new Error("Project context preparation cancelled");
      const status = await runtime.fileSystemPort.stat(
        { path: member.workspacePath, trace: traceContext },
        { signal },
      );
      if (status.kind !== "directory")
        throw new Error(`${member.workspacePath}: project member is not a directory`);
    }
    if (
      !snapshot.execution.routeToken &&
      !snapshot.members.some((member) => member.workspacePath === snapshot.execution.workspacePath)
    ) {
      const status = await runtime.fileSystemPort.stat(
        { path: snapshot.execution.workspacePath, trace: traceContext },
        { signal },
      );
      if (status.kind !== "directory")
        throw new Error("Project execution folder is not a directory");
    }
    if (traceContext && !snapshot.members.some((member) => member.routeToken))
      await prepareProjectFilesystemMcp(runtime, snapshot, traceContext);
    if (snapshot.members.some((member) => member.routeToken)) {
      runtime.projectLspAvailable = await runtime.probeProjectLsp?.(snapshot, signal);
    }
    // 最后一次 stat/MCP await 可能在取消后才完成，发布范围与 cwd 前必须再验证本轮仍有效。
    signal.throwIfAborted();
  } catch (error) {
    // 目录校验失败或取消时必须清除旧 project_scope，避免未准入或已失效范围残留在历史中。
    clearProjectScopeEntries(runtime);
    throw error;
  }
  runtime.projectContextForTools = snapshot;
  if (runtime.registry && (runtime.lspPort || snapshot.members.some((member) => member.routeToken)))
    refreshBranchAwareBuiltInTools(runtime);
  // 主要目录曾仅改变标记，Bash 仍使用历史主路径；在原串行 turn 边界应用已准入的 cwd，不能读取新草稿。
  runtime.setWorkingDirectory(snapshot.execution.workspacePath);
  const formattedScope = formatProjectContextSnapshot(snapshot);
  // 根因：此前每轮无条件先过滤删除历史中的旧 project_scope 再在末尾重新 addUser，即使范围未变，
  // 也会令其后全部历史消息下标 -1 移位，导致跨轮前缀缓存大面积失效。
  // 修复依据：校验通过后若正文与最新一条 project_scope 一致则原地保留；范围实际变更时仅追加到末尾，
  // 保持既有前缀稳定，并由 steerTurn 通过 findLast 始终读取最新范围。
  if (previousScopeText !== formattedScope) {
    runtime.messageHistory.addUser(formattedScope, {
      source: "project_scope",
    });
  }
}
