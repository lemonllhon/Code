import type { TeamChatNotice, TeamGoal, TeamMember, TeamRoom, TeamTask } from "@lcode/shared";
import {
  hasTeamMemorySecret,
  resolveMemberByHandle,
  type TeamActionsEnvelope,
} from "../domain/protocol.js";
import type { TeamChatStorePort } from "./ports.js";

function makeId(prefix: string, now: number): string {
  return `${prefix}_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export interface AppliedTeamActionsResult {
  notices: TeamChatNotice[];
  eventLines: string[];
}

/**
 * 将成员回复中经校验的结构化动作（Goal 阶段推进、任务板登记、群/角色双层记忆）
 * 原子应用到 SQLite 协调仓储；严格执行管理员权限、阶段证据门禁与凭据记忆硬隔离。
 */
export function applyMemberTeamActions(params: {
  store: TeamChatStorePort;
  room: TeamRoom;
  member: TeamMember;
  members: readonly TeamMember[];
  actions: TeamActionsEnvelope;
  now: number;
}): AppliedTeamActionsResult {
  const { store, room, member, members, actions, now } = params;
  const notices: TeamChatNotice[] = [];
  const eventLines: string[] = [];

  if (actions.memories?.length) {
    for (const mem of actions.memories) {
      if (hasTeamMemorySecret(mem.title, mem.content)) {
        eventLines.push(`已拦截含敏感凭据的记忆写入「${mem.title}」（Vault 硬隔离）。`);
        continue;
      }
      const scopeKey = mem.scope === "group" ? room.roomId : member.roleName;
      store.upsertMemory({
        memoryId: makeId("tmem", now),
        scope: mem.scope,
        scopeKey,
        title: mem.title,
        content: mem.content,
        sourceRoomId: room.roomId,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  if (actions.tasks?.length) {
    const existingTasks = store.listTasks(room.roomId);
    const callCards = new Set(store.listCalls(room.roomId).map((call) => `task_${call.callId}`));
    for (const item of actions.tasks) {
      const matched =
        (item.taskId ? existingTasks.find((t) => t.taskId === item.taskId) : undefined) ??
        existingTasks.find(
          (t) =>
            t.ownerMemberId === member.memberId &&
            t.status !== "done" &&
            t.status !== "cancelled" &&
            (!item.title || t.title === item.title),
        );
      // 任务动作可以补充进度，但不能凭模型回复替换委派卡、抢走负责人或改写执行结果。
      if (matched && callCards.has(matched.taskId) && item.action !== "open") {
        if (
          item.action === "update" &&
          item.progress &&
          matched.ownerMemberId === member.memberId
        ) {
          store.upsertTask({ ...matched, progress: item.progress, updatedAt: now });
        }
        continue;
      }
      if (item.action === "open") {
        if (item.taskId && callCards.has(item.taskId)) continue;
        // 同一计划里的委派已自动建卡，避免管理员名下再挂一张永远进行中的同名卡。
        if (
          member.isAdmin &&
          item.title &&
          actions.delegate?.some((d) => item.title === d.taskTitle || item.title === d.goal)
        )
          continue;
        const task: TeamTask = {
          taskId: item.taskId ?? makeId("ttask", now),
          roomId: room.roomId,
          ownerMemberId: member.memberId,
          title: item.title ?? `${member.displayName} 任务`,
          status: "active",
          ...(item.progress ? { progress: item.progress } : {}),
          notes: [],
          createdAt: now,
          updatedAt: now,
        };
        store.upsertTask(task);
      } else if (matched) {
        const nextStatus =
          item.action === "complete"
            ? "done"
            : item.action === "cancel"
              ? "cancelled"
              : matched.status;
        store.upsertTask({
          ...matched,
          status: nextStatus,
          ...(item.progress ? { progress: item.progress } : {}),
          ...(item.resultSummary ? { resultSummary: item.resultSummary } : {}),
          updatedAt: now,
        });
      }
    }
  }

  if (actions.goal && member.isAdmin) {
    const { goal: currentGoal, pastGoals } = store.getGoalState(room.roomId);
    const act = actions.goal;
    if (act.action === "set" && act.title && act.objective) {
      const stages = (act.stages ?? []).map((stage, idx) => ({
        id: makeId(`stg${idx + 1}`, now),
        title: stage.title,
        acceptance: stage.acceptance ?? "",
        status: idx === 0 ? ("active" as const) : ("pending" as const),
        tasks: (stage.tasks ?? []).map((t, tIdx) => ({
          id: makeId(`gt${tIdx + 1}`, now),
          memberId: resolveMemberByHandle(members, t.member)?.memberId ?? member.memberId,
          title: t.title,
          status: "pending" as const,
        })),
      }));
      const nextGoal: TeamGoal = {
        id: makeId("tgoal", now),
        title: act.title,
        objective: act.objective,
        acceptance: act.acceptance ?? "",
        constraints: [],
        status: "active",
        currentStageIndex: 0,
        stages,
        updatedAt: now,
      };
      const archive = currentGoal ? [...pastGoals, currentGoal].slice(-5) : pastGoals;
      store.upsertGoal(room.roomId, nextGoal, archive);
      eventLines.push(`已设定群目标「${nextGoal.title}」（共 ${stages.length} 个阶段）。`);
    } else if (currentGoal && act.action === "pass") {
      if (!act.evidence?.trim()) {
        eventLines.push("阶段验收缺少证据，已拒绝推进下一阶段。");
      } else {
        const stages = currentGoal.stages.map((stage, idx) => {
          if (idx === currentGoal.currentStageIndex) {
            return {
              ...stage,
              status: "passed" as const,
              evidence: act.evidence,
              tasks: stage.tasks.map((t) => ({ ...t, status: "done" as const })),
            };
          }
          if (idx === currentGoal.currentStageIndex + 1) {
            return { ...stage, status: "active" as const };
          }
          return stage;
        });
        const nextIndex = Math.min(
          currentGoal.currentStageIndex + 1,
          Math.max(0, stages.length - 1),
        );
        const allPassed = stages.length > 0 && stages.every((s) => s.status === "passed");
        const nextGoal: TeamGoal = {
          ...currentGoal,
          stages,
          currentStageIndex: nextIndex,
          status: allPassed ? "complete" : "active",
          updatedAt: now,
        };
        store.upsertGoal(room.roomId, nextGoal, pastGoals);
        const passedStage = currentGoal.stages[currentGoal.currentStageIndex];
        eventLines.push(
          `阶段「${passedStage?.title ?? currentGoal.currentStageIndex + 1}」验收通过。`,
        );
        notices.push({
          kind: allPassed ? "goal_completed" : "stage_passed",
          roomId: room.roomId,
          roomName: room.name,
          summary: allPassed
            ? `群目标「${nextGoal.title}」已全部验收完成`
            : `阶段「${passedStage?.title ?? ""}」验收通过，推进下一阶段`,
        });
      }
    } else if (currentGoal && act.action === "rework") {
      const stages = currentGoal.stages.map((stage, idx) =>
        idx === currentGoal.currentStageIndex
          ? {
              ...stage,
              ...(act.reworkNote ? { reworkNote: act.reworkNote } : {}),
              tasks: stage.tasks.map((t) => ({ ...t, status: "pending" as const })),
            }
          : stage,
      );
      store.upsertGoal(room.roomId, { ...currentGoal, stages, updatedAt: now }, pastGoals);
      eventLines.push(`当前阶段触发返工：${act.reworkNote ?? "请按验收标准补充修订"}`);
    } else if (currentGoal && act.action === "complete") {
      if (!act.evidence?.trim()) {
        eventLines.push("总验收缺少证据，无法标记群目标完成。");
      } else {
        const nextGoal: TeamGoal = {
          ...currentGoal,
          status: "complete",
          stages: currentGoal.stages.map((s) => ({ ...s, status: "passed" as const })),
          updatedAt: now,
        };
        store.upsertGoal(room.roomId, nextGoal, pastGoals);
        eventLines.push(`群目标「${nextGoal.title}」已完成总验收。`);
        notices.push({
          kind: "goal_completed",
          roomId: room.roomId,
          roomName: room.name,
          summary: `群目标「${nextGoal.title}」总验收完成`,
        });
      }
    }
  }

  return { notices, eventLines };
}
