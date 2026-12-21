import { createHash } from "node:crypto";
import { TEAM_OBSERVER_CLOSED } from "./ports.js";
import {
  teamRoomDeletionPreviewSchema,
  type TeamChatChangeEvent,
  type TeamMember,
  type TeamRoom,
  type TeamRoomDeletionPreview,
} from "@lcode/shared";
import type {
  TeamChatStorePort,
  TeamMemberExecutionPort,
  TeamSessionCleanupPort,
  TeamSessionRecord,
} from "./ports.js";

function running(member: TeamMember): boolean {
  return member.status === "working" || member.status === "awaiting_approval";
}

// 只确认服务端读到的归属，调用方不能提交待删除的会话 ID 或路径。
function scopeToken(room: TeamRoom, members: TeamMember[], records: TeamSessionRecord[]): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        room.roomId,
        room.name,
        room.partIndex,
        room.project,
        room.deletionPending ? room.revision : null,
        members.map((m) => [m.memberId, m.roleName]),
        records,
      ]),
    )
    .digest("hex");
}

function deletionError(error: unknown) {
  const detail = error instanceof Error ? error.message : "";
  if (/^TEAM_DELETE_(?:BUSY|CHANGED|CONFLICT|UNAVAILABLE|LOCKED)$/.test(detail)) return error;
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  if (code === "TASK_LOCKED" || detail.includes("TASK_LOCKED"))
    return new Error("TEAM_DELETE_LOCKED");
  if (/TASK_CLEANUP_BUSY|running|stop it before/i.test(detail))
    return new Error("TEAM_DELETE_BUSY");
  return new Error("TEAM_DELETE_FAILED");
}

/** 删除期间的准入与在途回合由本窗口协调，冻结状态、历史归属和逐项进度只认 SQLite。 */
export class RoomDeletion {
  private closed = false;
  readonly activeAbortByKey = new Map<string, Set<AbortController>>();
  private readonly stopping = new Set<string>();
  private readonly inFlight = new Map<string, Set<Promise<unknown>>>();

  constructor(
    private readonly store: TeamChatStorePort,
    private readonly runner: TeamMemberExecutionPort,
    private readonly cleanup: TeamSessionCleanupPort | undefined,
    private readonly notify: (event: TeamChatChangeEvent) => void,
  ) {}

  track<T>(roomId: string, task: Promise<T>): Promise<T> {
    const tasks = this.inFlight.get(roomId) ?? new Set<Promise<unknown>>();
    this.inFlight.set(roomId, tasks);
    tasks.add(task);
    return task.finally(() => {
      tasks.delete(task);
      if (!tasks.size) this.inFlight.delete(roomId);
    });
  }

  isStopping(roomId: string) {
    return this.closed || this.stopping.has(roomId);
  }

  closeObservers() {
    this.closed = true;
    for (const controllers of this.activeAbortByKey.values()) {
      for (const controller of controllers) controller.abort(TEAM_OBSERVER_CLOSED);
    }
  }

  assertWritable(roomId: string) {
    if (
      this.isStopping(roomId) ||
      this.store.getRoom(roomId)?.deletionPending ||
      this.store.isRoomDeletionClaimed(roomId)
    )
      throw new Error("TEAM_DELETE_BUSY");
  }

  assertInactive(roomId: string, memberId?: string) {
    if (
      this.store.isRoomTurnActive(roomId, memberId) ||
      this.store
        .listMembers(roomId)
        .some(
          (member) =>
            (!memberId || member.memberId === memberId) &&
            (running(member) || this.activeAbortByKey.has(`${roomId}:${member.memberId}`)),
        )
    )
      throw new Error("TEAM_DELETE_BUSY");
  }

  private describe(room: TeamRoom) {
    const members = this.store.listMembers(room.roomId);
    const records = this.store.listRoomSessions(room.roomId);
    const scope = scopeToken(room, members, records);
    const hasActive =
      members.some(running) ||
      this.inFlight.has(room.roomId) ||
      this.store.isRoomTurnActive(room.roomId);
    return {
      members,
      records,
      scope,
      hasActive,
      confirmationToken: `${scope}.${room.revision}.${Number(hasActive)}`,
    };
  }

  async preview(roomId: string): Promise<TeamRoomDeletionPreview> {
    const room = this.store.getRoom(roomId);
    if (!room) throw new Error("TEAM_DELETE_CHANGED");
    this.store.assertRoomSessionOwnership(roomId);
    const { members, records, hasActive, confirmationToken } = this.describe(room);
    const remaining = records.filter((record) => !record.completed);
    let messageCount: number | null = 0;
    for (const record of remaining) {
      // 旧端或离线时无法取得可靠统计，绝不以群消息数代替。
      const count = await this.cleanup?.countMessages(record).catch(() => null);
      if (count == null) {
        messageCount = null;
        break;
      }
      messageCount += count;
    }
    return teamRoomDeletionPreviewSchema.parse({
      roomId,
      roomName: room.name,
      memberCount: members.length,
      sessionCount: records.length,
      messageCount,
      completedCount: records.length - remaining.length,
      hasActive,
      hasWorktree:
        room.project?.isolation === "worktree" ||
        records.some((r) => r.project?.isolation === "worktree"),
      confirmationToken,
      pending: Boolean(room.deletionPending),
    });
  }

  private async drain(room: TeamRoom, members: TeamMember[]) {
    const { roomId } = room;
    const active = members.filter(
      (member) => running(member) || this.activeAbortByKey.has(`${roomId}:${member.memberId}`),
    );
    // 只靠成员状态无法证明新建会话的回执已写入。必须等待本机在途回合结束后重新核对。
    for (const member of active) {
      this.activeAbortByKey
        .get(`${roomId}:${member.memberId}`)
        ?.forEach((controller) => controller.abort());
    }
    const stops = await Promise.allSettled(
      active.map(async (member) => {
        if (member.boundSessionId)
          await this.runner.stopMemberSession({
            room,
            sessionId: member.boundSessionId,
            forDeletion: true,
          });
      }),
    );
    while (this.inFlight.has(roomId)) await Promise.allSettled(this.inFlight.get(roomId)!);
    const failed = stops.find((result) => result.status === "rejected");
    if (failed)
      throw new Error(
        failed.reason instanceof Error && failed.reason.message === "TEAM_DELETE_UNAVAILABLE"
          ? "TEAM_DELETE_UNAVAILABLE"
          : "TEAM_DELETE_BUSY",
      );
    // 应用重启后可能只剩持久化的工作中标记。原端明确停止后仅结算未变化的绑定，
    // 随后的任务永久清理仍会在 CLI 排他区重新检查运行中、待审批与队列。
    for (const latest of this.store.listMembers(roomId).filter(running)) {
      const old = active.find((m) => m.memberId === latest.memberId);
      if (
        !old?.boundSessionId ||
        old.boundSessionId !== latest.boundSessionId ||
        old.updatedAt !== latest.updatedAt
      )
        throw new Error("TEAM_DELETE_BUSY");
      this.store.upsertMember(roomId, {
        ...latest,
        status: "paused",
        activeTaskSummary: undefined,
      });
    }
  }

  private updated(roomId: string) {
    const snap = this.store.getRoomSnapshot(roomId);
    if (snap)
      this.notify({ roomId, seq: snap.latestSeq, revision: snap.revision, kind: "updated" });
  }

  async remove(room: TeamRoom, confirmationToken: string) {
    const { roomId } = room;
    if (this.isStopping(roomId)) throw new Error("TEAM_DELETE_BUSY");
    this.store.claimRoomDeletion(roomId);
    this.stopping.add(roomId);
    try {
      const initial = this.describe(room);
      if (initial.confirmationToken !== confirmationToken) throw new Error("TEAM_DELETE_CHANGED");
      this.store.assertRoomSessionOwnership(roomId);
      if (!room.deletionPending && initial.hasActive) await this.drain(room, initial.members);
      this.store.beginRoomDeletion(roomId, (latest, records) => {
        const members = this.store.listMembers(roomId);
        if (scopeToken(latest, members, records) !== initial.scope)
          throw new Error("TEAM_DELETE_CHANGED");
        if (members.some(running)) throw new Error("TEAM_DELETE_BUSY");
      });
      this.updated(roomId);
      for (const record of initial.records) {
        if (record.completed) continue;
        if (!this.cleanup) throw new Error("TEAM_DELETE_UNAVAILABLE");
        await this.cleanup.purge(record);
        this.store.markRoomSessionDeleted(record);
      }
      const revision = this.store.getRoom(roomId)?.revision ?? room.revision;
      if (!this.store.deleteRoom(roomId)) throw new Error("TEAM_DELETE_CHANGED");
      this.notify({ roomId, seq: 0, revision: revision + 1, kind: "deleted" });
    } catch (error) {
      this.updated(roomId);
      throw deletionError(error);
    } finally {
      this.stopping.delete(roomId);
      this.store.releaseRoomDeletion(roomId);
    }
  }
}
