import { Emitter } from "@lcode/rpc";
import {
  createTeamRoomInputSchema,
  listTeamMemoriesInputSchema,
  parseQuickTeamInputSchema,
  sendTeamMessageInputSchema,
  teamRoomControlInputSchema,
  teamRoomDeletionRequestSchema,
  teamRoomListFilterSchema,
  teamRoomMutationSchema,
  teamRoomSnapshotRequestSchema,
  type TeamChatChangeEvent,
  type TeamMember,
  type TeamRoom,
  type TeamRoomSnapshot,
} from "@lcode/shared";
import type { ITeamChatService } from "../contract.js";
import { assertNoSecretInTeamMemory } from "../domain/protocol.js";
import { parseQuickTeamPrompt } from "../domain/quickTeamParser.js";
import { TeamChatCoordinator } from "./coordinator.js";
import { RoomDeletion } from "./roomDeletion.js";
import type {
  TeamChatStorePort,
  TeamMemberExecutionPort,
  TeamSessionCleanupPort,
} from "./ports.js";

function makeId(prefix: string, now: number): string {
  return `${prefix}_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function buildMemberFromInput(
  input: ReturnType<typeof createTeamRoomInputSchema.parse>["members"][number],
  now: number,
): TeamMember {
  return {
    memberId: input.memberId ?? makeId("tmem", now),
    roleName: input.roleName,
    displayName: input.displayName,
    avatar: input.avatar ?? (input.displayName.slice(0, 1) || "M"),
    color: input.color ?? "blue",
    readOnly: input.readOnly ?? false,
    isAdmin: input.isAdmin ?? false,
    ...(input.systemPrompt ? { systemPrompt: input.systemPrompt } : {}),
    ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
    ...(input.fallbackSelection ? { fallbackSelection: input.fallbackSelection } : {}),
    skills: input.skills ?? [],
    status: "idle",
    lastReadSeq: 0,
    updatedAt: now,
  };
}

export function createTeamChatAppService(deps: {
  store: TeamChatStorePort;
  runner: TeamMemberExecutionPort;
  sessionCleanup?: TeamSessionCleanupPort;
  now?: () => number;
}): { service: ITeamChatService; dispose(): void } {
  const nowFn = deps.now ?? (() => Date.now());
  const emitter = new Emitter<TeamChatChangeEvent>();
  const deletion = new RoomDeletion(deps.store, deps.runner, deps.sessionCleanup, (event) =>
    emitter.fire(event),
  );
  const coordinator = new TeamChatCoordinator(
    deps.store,
    deps.runner,
    (event) => emitter.fire(event),
    nowFn,
    deletion,
  );

  const emitRoomUpdated = (roomId: string, kind: TeamChatChangeEvent["kind"] = "updated"): void => {
    const snap = deps.store.getRoomSnapshot(roomId, 0);
    emitter.fire({
      roomId,
      seq: snap?.latestSeq ?? 0,
      revision: snap?.revision ?? 0,
      kind,
    });
  };

  const service: ITeamChatService = {
    onDidChange: emitter.event,

    async listRooms(filter) {
      const parsed = filter ? teamRoomListFilterSchema.parse(filter) : undefined;
      return deps.store.listRooms(parsed);
    },

    async getRoomSnapshot(request) {
      const parsed = teamRoomSnapshotRequestSchema.parse(request);
      const snap = deps.store.getRoomSnapshot(parsed.roomId, parsed.afterSeq);
      if (!snap) return null;
      return { ...snap, liveTurns: coordinator.getLiveTurns(parsed.roomId) };
    },

    async parseQuickTeam(input) {
      return parseQuickTeamPrompt(parseQuickTeamInputSchema.parse(input));
    },

    async previewRoomDeletion(input) {
      return deletion.preview(teamRoomDeletionRequestSchema.parse(input).roomId);
    },

    async createRoom(rawInput) {
      const input = createTeamRoomInputSchema.parse(rawInput);
      const now = nowFn();
      const roomId = makeId("room", now);
      const members = input.members.map((m) => buildMemberFromInput(m, now));
      const admin = members.find((m) => m.isAdmin) ?? members[0] ?? null;
      if (admin && !admin.isAdmin) admin.isAdmin = true;

      const room: TeamRoom = {
        roomId,
        name: input.name,
        announcement: input.announcement ?? "",
        project: input.project ?? null,
        permissionMode: input.permissionMode ?? "build",
        adminMemberId: admin?.memberId ?? null,
        partIndex: 1,
        status: "idle",
        stagnantCount: 0,
        revision: 0,
        createdAt: now,
        updatedAt: now,
      };
      const snapshot = deps.store.createRoom(room, members);
      emitRoomUpdated(roomId, "created");

      if (input.initialPrompt?.trim()) {
        await coordinator.sendMessage({ roomId, text: input.initialPrompt.trim() });
        const fresh = deps.store.getRoomSnapshot(roomId);
        return fresh ? { ...fresh, liveTurns: coordinator.getLiveTurns(roomId) } : snapshot;
      }
      return snapshot;
    },

    async mutateRoom(rawInput): Promise<TeamRoomSnapshot | null> {
      const input = teamRoomMutationSchema.parse(rawInput);
      const room = deps.store.getRoom(input.roomId);
      if (!room) return null;
      if (input.kind === "delete") {
        await deletion.remove(room, input.confirmationToken);
        return null;
      }
      deletion.assertWritable(room.roomId);
      // 在途的首次建会话必须先完成登记，否则换段或移除会丢失其原工作区。
      if (input.kind === "bindProject" || input.kind === "removeMember") {
        deletion.assertInactive(
          room.roomId,
          input.kind === "removeMember" ? input.memberId : undefined,
        );
      }
      const now = nowFn();

      switch (input.kind) {
        case "rename":
          deps.store.updateRoom({ ...room, name: input.name, updatedAt: now });
          break;
        case "archive":
          deps.store.updateRoom({
            ...room,
            // 归档只控制列表可见性。覆盖正在执行或暂停的状态会让还原后的“继续”错开原断点。
            status:
              room.status === "idle" || room.status === "archived"
                ? input.archived
                  ? "archived"
                  : "idle"
                : room.status,
            archivedAt: input.archived ? now : undefined,
            updatedAt: now,
          });
          break;
        case "bindProject": {
          // 中途挂载/切换项目或 Worktree：推进 partIndex 换段，保留全部群历史，重置成员会话绑定以便下轮切入新工作区。
          const nextPart = room.partIndex + 1;
          deps.store.updateRoom({
            ...room,
            project: input.project,
            partIndex: nextPart,
            status: room.status === "archived" ? "archived" : "idle",
            updatedAt: now,
          });
          for (const member of deps.store.listMembers(room.roomId)) {
            deps.store.upsertMember(room.roomId, {
              ...member,
              boundSessionId: undefined,
              // 断点归原项目段所有，换段不能把旧成员请求当成新项目的首次执行。
              status: "idle",
              activeTaskSummary: undefined,
              lastErrorCode: undefined,
              lastErrorMessage: undefined,
              lastFailureSource: undefined,
              lastTurnMessageId: undefined,
              updatedAt: now,
            });
          }
          deps.store.appendMessage(room.roomId, {
            roomId: room.roomId,
            messageId: makeId("tmsg", now),
            partIndex: nextPart,
            envelope: "event",
            senderType: "system",
            senderName: "系统协调",
            text: input.project
              ? `已挂载项目「${input.project.projectLabel ?? input.project.workspacePath}」（第 ${nextPart} 段），群历史完整保留，后续发言将切入新工作区。`
              : `已解除项目绑定并切回自由群（第 ${nextPart} 段）。`,
            mentions: [],
            attachments: [],
            meta: { kind: "project_bound", partIndex: nextPart },
            createdAt: now,
          });
          break;
        }
        case "setPermissionMode":
          deps.store.updateRoom({
            ...room,
            permissionMode: input.permissionMode,
            updatedAt: now,
          });
          break;
        case "addMember": {
          const member = buildMemberFromInput(input.member, now);
          deps.store.upsertMember(room.roomId, member);
          deps.store.updateRoom({ ...room, updatedAt: now });
          break;
        }
        case "removeMember": {
          deps.store.deleteMember(room.roomId, input.memberId);
          const nextAdmin =
            room.adminMemberId === input.memberId
              ? (deps.store.listMembers(room.roomId)[0]?.memberId ?? null)
              : room.adminMemberId;
          deps.store.updateRoom({ ...room, adminMemberId: nextAdmin, updatedAt: now });
          break;
        }
        case "updateMemberModel": {
          const target = deps.store
            .listMembers(room.roomId)
            .find((m) => m.memberId === input.memberId);
          if (target) {
            deps.store.upsertMember(room.roomId, {
              ...target,
              modelSelection:
                input.modelSelection === undefined
                  ? target.modelSelection
                  : (input.modelSelection ?? undefined),
              fallbackSelection:
                input.fallbackSelection === undefined
                  ? target.fallbackSelection
                  : (input.fallbackSelection ?? undefined),
              updatedAt: now,
            });
            deps.store.updateRoom({ ...room, updatedAt: now });
          }
          break;
        }
        case "updateMemberSkills": {
          const target = deps.store
            .listMembers(room.roomId)
            .find((m) => m.memberId === input.memberId);
          if (target) {
            deps.store.upsertMember(room.roomId, {
              ...target,
              skills: input.skills,
              updatedAt: now,
            });
            deps.store.updateRoom({ ...room, updatedAt: now });
          }
          break;
        }
        case "updateGoal": {
          const { goal: prev, pastGoals } = deps.store.getGoalState(room.roomId);
          const nextPast =
            prev && input.goal && prev.id !== input.goal.id ? [...pastGoals, prev] : pastGoals;
          deps.store.upsertGoal(room.roomId, input.goal, nextPast);
          deps.store.updateRoom({ ...room, updatedAt: now });
          break;
        }
        case "upsertTask": {
          const existing = input.taskId
            ? deps.store.listTasks(room.roomId).find((t) => t.taskId === input.taskId)
            : undefined;
          deps.store.upsertTask({
            taskId: input.taskId ?? makeId("ttask", now),
            roomId: room.roomId,
            ownerMemberId: input.ownerMemberId,
            title: input.title,
            status: input.status ?? existing?.status ?? "active",
            ...(input.progress !== undefined
              ? { progress: input.progress }
              : existing?.progress
                ? { progress: existing.progress }
                : {}),
            ...(input.resultSummary !== undefined
              ? { resultSummary: input.resultSummary }
              : existing?.resultSummary
                ? { resultSummary: existing.resultSummary }
                : {}),
            notes: existing?.notes ?? [],
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
          });
          deps.store.updateRoom({ ...room, updatedAt: now });
          break;
        }
        case "addTaskNote": {
          const existing = deps.store.listTasks(room.roomId).find((t) => t.taskId === input.taskId);
          if (existing) {
            deps.store.upsertTask({
              ...existing,
              notes: [...existing.notes, { text: input.note, createdAt: now }].slice(-20),
              updatedAt: now,
            });
            deps.store.updateRoom({ ...room, updatedAt: now });
          }
          break;
        }
        case "addMemory": {
          assertNoSecretInTeamMemory(input.title, input.content);
          deps.store.upsertMemory({
            memoryId: makeId("tmem", now),
            scope: input.scope,
            scopeKey: input.scopeKey,
            title: input.title,
            content: input.content,
            sourceRoomId: room.roomId,
            createdAt: now,
            updatedAt: now,
          });
          deps.store.updateRoom({ ...room, updatedAt: now });
          break;
        }
        case "deleteMemory": {
          deps.store.deleteMemory(input.memoryId);
          deps.store.updateRoom({ ...room, updatedAt: now });
          break;
        }
      }

      emitRoomUpdated(room.roomId, "updated");
      const fresh = deps.store.getRoomSnapshot(room.roomId);
      return fresh ? { ...fresh, liveTurns: coordinator.getLiveTurns(room.roomId) } : null;
    },

    async sendMessage(rawInput) {
      const input = sendTeamMessageInputSchema.parse(rawInput);
      deletion.assertWritable(input.roomId);
      return coordinator.sendMessage(input);
    },

    async controlRoom(rawInput) {
      const input = teamRoomControlInputSchema.parse(rawInput);
      deletion.assertWritable(input.roomId);
      const snap = await deletion.track(input.roomId, coordinator.controlRoom(input));
      return { ...snap, liveTurns: coordinator.getLiveTurns(snap.room.roomId) };
    },

    async listMemories(rawInput) {
      const input = listTeamMemoriesInputSchema.parse(rawInput);
      return deps.store.listMemories(input.roomId, input.roleNames);
    },
  };

  return {
    service,
    dispose() {
      deletion.closeObservers();
      emitter.dispose();
    },
  };
}
