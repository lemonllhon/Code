import { isRemoteWorkspaceIdentity, type TeamRoomProjectBinding } from "@lcode/shared";
import { getConversationWorkspaceDir } from "#src/foundation/paths.js";
import type { ILCodeAgentService } from "#src/domains/session/agent-host/lcodeAgent.js";
import {
  assertV4CommandAckOk,
  createHostCommandEnvelope,
} from "#src/domains/session/agent-host/lcodeV4HostCommand.js";
import type { ILCodeTaskService } from "#src/domains/session/task-index/lcodeTaskService.js";
import type { TeamSessionCleanupPort, TeamSessionRecord } from "../app/ports.js";
import { memberResumeBlocker } from "./sessionSnapshotHelpers.js";

export interface TeamCleanupTarget {
  agentService: Pick<ILCodeAgentService, "cleanupTaskSessions"> &
    Partial<Pick<ILCodeAgentService, "readSession" | "sendConversationCommandV4">>;
  taskService: Pick<ILCodeTaskService, "deleteTask">;
}

export type TeamChatCleanupResolver = (
  project: TeamRoomProjectBinding,
) => (TeamCleanupTarget & { remoteSessionId: string }) | null;

export function createTeamSessionCleanup(
  local: TeamCleanupTarget,
  resolveRemote?: TeamChatCleanupResolver,
): TeamSessionCleanupPort {
  function route({ project }: TeamSessionRecord) {
    // 成员可能已被移除或转到其他项目，必须使用当初创建会话的根工作区，不使用当前群绑定或检出目录。
    const workspaceIdentity = project?.workspaceIdentity?.trim();
    const scope = {
      workspacePath: project?.workspacePath ?? getConversationWorkspaceDir(),
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
    };
    if (
      project &&
      (project.remoteSessionId ||
        isRemoteWorkspaceIdentity(workspaceIdentity ?? "") ||
        isRemoteWorkspaceIdentity(project.workspaceKey))
    ) {
      // 预览和实际删除可能隔着一次 SSH/WSL 重连，必须分别获取当前连接，无法确认身份就保留断点。
      const remote = workspaceIdentity ? resolveRemote?.(project) : null;
      if (!remote?.remoteSessionId) throw new Error("TEAM_DELETE_UNAVAILABLE");
      return { scope, target: remote, attachment: { remoteSessionId: remote.remoteSessionId } };
    }
    return { scope, target: local, attachment: {} };
  }

  return {
    resolveStopProject(record) {
      // 重连后原项目身份不变，前台停止和后台取消必须使用同一套连接解析规则。
      const { attachment } = route(record);
      return record.project ? { ...record.project, ...attachment } : null;
    },
    async inspectActivity(record) {
      // 预览不恢复冷会话。只有原 Host 的同一成员快照可以提供可取消的任务 ID。
      let resolved;
      try {
        resolved = route(record);
      } catch {
        return null;
      }
      const { scope, target, attachment } = resolved;
      const session = { ...scope, ...attachment, sessionId: record.sessionId };
      const snapshot = await target.agentService
        .readSession?.({
          ...session,
          runtimePolicy: "existing-only",
          messageLimit: 1,
          projectionProfile: "task-index",
        })
        .catch(() => null);
      if (!snapshot) return null;
      if (memberResumeBlocker(snapshot, session, record.project))
        throw new Error("TEAM_DELETE_CONFLICT");
      const jobs = snapshot.projection.backgroundJobs;
      const ids = jobs.flatMap((job) =>
        job.status === "running" &&
        job.cancellable === true &&
        typeof job.taskId === "string" &&
        job.taskId.trim()
          ? [job.taskId]
          : [],
      );
      return {
        activeTurnId: snapshot.runtime.activeTurnId,
        pendingRequestIds: [...snapshot.runtime.pendingRequestIds].sort(),
        backgroundWorkIds: [...new Set(ids)].sort(),
      };
    },
    async cancelBackgroundWork(record, workId) {
      const { scope, target, attachment } = route(record);
      if (!target.agentService.sendConversationCommandV4)
        throw new Error("TEAM_DELETE_UNAVAILABLE");
      const envelope = createHostCommandEnvelope({
        type: "cancelBackgroundWork",
        sessionId: record.sessionId,
        payload: { workId },
      });
      const ack = await target.agentService.sendConversationCommandV4({
        ...scope,
        ...attachment,
        envelope,
      });
      assertV4CommandAckOk(
        "cancelBackgroundWork",
        ack,
        "stop team background task before deletion",
      );
    },
    async countMessages(record) {
      const { scope, target, attachment } = route(record);
      // 不传 sessionIds 的查询只读且不唤醒会话。旧端不支持统计时不能把未知伪报为零。
      const result = await target.agentService.cleanupTaskSessions({
        ...scope,
        ...attachment,
        cleanup: { ...scope, rootSessionId: record.sessionId, includeMessageCount: true },
      });
      return result.messageCount ?? null;
    },
    async purge(record) {
      const { scope, target, attachment } = route(record);
      await target.taskService.deleteTask({
        ...scope,
        ...attachment,
        taskId: record.sessionId,
        purgeHistory: true,
        purgeCliSession: true,
      });
    },
  };
}
