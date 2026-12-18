import type { SessionId } from "@lcode/contracts";
import {
  lcodeSessionTaskCleanupParamsSchema,
  type LCodeSessionTaskCleanupRefusalCode,
} from "@lcode/shared";
import { parseParams, type LCodeProtocolAgentServerContext } from "./server-types.js";

class TaskCleanupRefusal extends Error {
  constructor(
    readonly code: LCodeSessionTaskCleanupRefusalCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * 受信 Host 的单任务物理删除维护入口：
 * - 排他维护门禁阻止并发发送/恢复越过运行态校验；
 * - 拒绝任何活跃运行、待决交互或排队阻塞命令中的任务；
 * - 同时驱逐 resident 会话并从存活 Agent 的 V4 indexPublishers 移除冷/热会话摘要；
 * - 物理清理 SQLite 记录与 model-io / runtime 私有目录，不影响项目、工作树与独立分叉任务。
 */
export async function cleanupTaskSessions(
  context: LCodeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const params = parseParams(lcodeSessionTaskCleanupParamsSchema, rawParams);
  const store = context.deps.sessionStore;
  if (!store?.taskCleanup) {
    throw new Error("Agent does not support permanent single-task deletion; update the Agent");
  }
  const run = async () => {
    context.assertServing?.();
    const matching = await store.taskCleanup!({ ...params, sessionIds: undefined });
    if (!params.sessionIds) return matching;
    const allowed = new Set(matching.sessionIds);
    for (const id of params.sessionIds) {
      if (!allowed.has(id)) {
        throw new TaskCleanupRefusal(
          "TASK_CLEANUP_SCOPE_CHANGED",
          "Session is outside the confirmed task cleanup scope",
        );
      }
    }
    if (allowed.size !== new Set(params.sessionIds).size) {
      throw new TaskCleanupRefusal(
        "TASK_CLEANUP_SCOPE_CHANGED",
        "Task cleanup set changed; query again before deleting",
      );
    }
    const targetIds = [...new Set([params.rootSessionId, ...params.sessionIds])];
    for (const id of targetIds) {
      const record = context.sessions.get(id);
      if (!record) continue;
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
      ) {
        throw new TaskCleanupRefusal(
          "TASK_CLEANUP_BUSY",
          "Task session is running; stop it before deleting the task",
        );
      }
    }
    for (const id of targetIds) {
      const record = context.sessions.get(id);
      if (record) {
        record.unsubscribe?.();
        await record.app.close?.();
        context.v4Gateway?.disposeSession(id);
        context.sessions.delete(id);
        await record.eventStore.deleteSession(id as SessionId);
      } else {
        // 冷会话不在 resident 池中，仍需清理 V4 indexPublishers 种子与未钉住的 CommandInbox 缓存。
        context.v4Gateway?.disposeSession(id);
      }
    }
    const deleted = await store.taskCleanup!(params);
    if (deleted.sessionIds.length && !context.deps.deleteSessionDiagnostics) {
      throw new Error("Task diagnostics deletion capability is unavailable");
    }
    if (deleted.sessionIds.length) {
      await context.deps.deleteSessionDiagnostics?.(deleted.sessionIds);
    }
    return deleted;
  };
  const maintenanceIds = [...new Set([params.rootSessionId, ...(params.sessionIds ?? [])])];
  return params.sessionIds && context.sessionResidentPool
    ? context.sessionResidentPool.withMaintenance(maintenanceIds, run, {
        exclusiveProtocol: true,
        currentProtocolOperation: true,
      })
    : run();
}
