import type { SessionId } from "@lcode/contracts";
import { lcodeSessionWorkspaceCleanupParamsSchema } from "@lcode/shared";
import { parseParams, type LCodeProtocolAgentServerContext } from "./server-types.js";

/** 受信 Host 的项目维护入口：不 hydrate、不调用模型，不把关闭会话误当作永久删除。 */
export async function cleanupWorkspaceSessions(
  context: LCodeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const params = parseParams(lcodeSessionWorkspaceCleanupParamsSchema, rawParams);
  const workspaceKey = params.workspaceIdentity?.trim() || params.workspacePath;
  const residentSessionIds = () =>
    [...context.sessions].filter(([, record]) => record.workspace?.workspaceKey === workspaceKey &&
      (!params.projectCombinationId ||
        (record.workspace.projectCombinationId ?? record.workspace.executionSetRef?.projectId) === params.projectCombinationId),
    ).map(([id]) => id);
  const store = context.deps.sessionStore;
  if (!store?.workspaceCleanup)
    throw new Error("Agent does not support permanent project chat deletion; update the Agent");
  const run = async () => {
    context.assertServing?.();
    const matching = await store.workspaceCleanup!({ ...params, sessionIds: undefined });
    if (!params.sessionIds) return matching;
    const allowed = new Set(matching.sessionIds);
    const closingIds = [...new Set([...params.sessionIds, ...residentSessionIds()])];
    for (const id of params.sessionIds) {
      if (!allowed.has(id))
        throw new Error("Session is outside the confirmed workspace cleanup scope");
    }
    for (const id of closingIds) {
      const record = context.sessions.get(id);
      if (!record) continue;
      // 恢复历史会话可能自动启动压缩。只有确认删除持有维护门禁并会等待 close 时，才能忽略这类可取消工作。
      const options = {
        allowBackgroundCompactShutdown: Boolean(context.sessionResidentPool && record.app.close),
      };
      if (
        record.activeAbortController ||
        record.residencyFinalizationCount ||
        (record.app.readResidencySnapshot?.(options).hasResidencyBlockingWork ??
          record.app.runtime.hasResidencyBlockingWork(options)) ||
        context.v4Interactions.hasPendingForSession(id) ||
        context.v4Gateway?.hasResidencyBlockingCommands(id)
      )
        throw new Error("Project session is running; stop it before deleting the project");
    }
    if (allowed.size !== new Set(params.sessionIds).size)
      throw new Error("Workspace cleanup set changed; query again before deleting");
    for (const id of closingIds) {
      const record = context.sessions.get(id);
      if (!record) continue;
      record.unsubscribe?.();
      await record.app.close?.();
      context.v4Gateway?.disposeSession(id);
      context.sessions.delete(id);
      await record.eventStore.deleteSession(id as SessionId);
    }
    const deleted = await store.workspaceCleanup!(params);
    if (deleted.sessionIds.length && !context.deps.deleteSessionDiagnostics)
      throw new Error("Project diagnostics deletion capability is unavailable");
    await context.deps.deleteSessionDiagnostics?.(deleted.sessionIds);
    return deleted;
  };
  // 与受信资源释放共享排他维护边界；新建/发送不能越过冻结集合与正文清理。
  // 中文依据：按目录关闭会误停正在运行的基础项目；组合只接管自己的常驻会话与持久证明中的子会话。
  const maintenanceIds = [...new Set([...(params.sessionIds ?? []), ...residentSessionIds()])];
  return params.sessionIds && context.sessionResidentPool
    ? context.sessionResidentPool.withMaintenance(maintenanceIds, run, {
        exclusiveProtocol: true,
        currentProtocolOperation: true,
      })
    : run();
}
