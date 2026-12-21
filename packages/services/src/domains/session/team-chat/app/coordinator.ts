import { resolveTeamCheckpoint } from "@lcode/shared";
import { needsTurnObservation } from "./shouldObserveMemberTurn.js";
import type {
  SendTeamMessageInput,
  TeamCall,
  TeamChatChangeEvent,
  TeamChatNotice,
  TeamMember,
  TeamMemberLiveTurn,
  TeamMessageReceipt,
  TeamRoom,
  TeamRoomControlInput,
  TeamRoomSnapshot,
} from "@lcode/shared";
import { checkDelegation } from "../domain/delegation.js";
import {
  computeProgressSignature,
  isContinueDirective,
  parseUserMentions,
} from "../domain/protocol.js";
import { runSingleMemberTurn } from "./memberTurnExecutor.js";
import { handleControlRoom } from "./controlHandler.js";
import type { RoomDeletion } from "./roomDeletion.js";
import type {
  MemberTurnDispatchContext,
  TeamChatStorePort,
  TeamMemberExecutionPort,
} from "./ports.js";

const STAGNANT_PAUSE_LIMIT = 3;

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export class TeamChatCoordinator {
  private readonly liveTurnsByRoom = new Map<string, Map<string, TeamMemberLiveTurn>>();
  private readonly approvalFlights = new Map<string, Promise<void>>();

  constructor(
    private readonly store: TeamChatStorePort,
    private readonly runner: TeamMemberExecutionPort,
    private readonly emitChange: (event: TeamChatChangeEvent) => void,
    private readonly nowFn: () => number = () => Date.now(),
    private readonly deletion: RoomDeletion,
  ) {}

  getLiveTurns(roomId: string): TeamMemberLiveTurn[] {
    const map = this.liveTurnsByRoom.get(roomId);
    return map ? [...map.values()] : [];
  }

  private setLiveTurn = (roomId: string, turn: TeamMemberLiveTurn): void => {
    let map = this.liveTurnsByRoom.get(roomId);
    if (!map) {
      map = new Map();
      this.liveTurnsByRoom.set(roomId, map);
    }
    map.set(turn.memberId, turn);
    const room = this.store.getRoom(roomId);
    this.emitChange({
      roomId,
      seq: 0,
      revision: room?.revision ?? 0,
      kind: "progress",
    });
  };

  private clearLiveTurn = (roomId: string, memberId: string): void => {
    const map = this.liveTurnsByRoom.get(roomId);
    if (!map?.delete(memberId)) return;
    if (map.size === 0) this.liveTurnsByRoom.delete(roomId);
  };

  private notifyRoom = (
    roomId: string,
    kind: TeamChatChangeEvent["kind"],
    notice?: TeamChatNotice,
  ): void => {
    const snap = this.store.getRoomSnapshot(roomId, 0);
    this.emitChange({
      roomId,
      seq: snap?.latestSeq ?? 0,
      revision: snap?.revision ?? 0,
      kind,
      ...(notice ? { notice } : {}),
    });
  };

  private appendSystemEvent = (
    room: TeamRoom,
    text: string,
    meta?: Record<string, unknown>,
    notice?: TeamChatNotice,
  ): void => {
    this.store.appendMessage(room.roomId, {
      roomId: room.roomId,
      messageId: makeId("tmsg"),
      partIndex: room.partIndex,
      envelope: "event",
      senderType: "system",
      senderName: "系统协调",
      text,
      mentions: [],
      attachments: [],
      ...(meta ? { meta } : {}),
      createdAt: this.nowFn(),
    });
    this.notifyRoom(room.roomId, notice ? "notice" : "message", notice);
  };

  async sendMessage(input: SendTeamMessageInput): Promise<TeamMessageReceipt> {
    const room = this.store.getRoom(input.roomId);
    if (!room) throw new Error(`Team room not found: ${input.roomId}`);
    const members = this.store.listMembers(room.roomId);
    const parsedMentions = parseUserMentions(input.text, members);
    const busy = members.some((m) => m.status === "working" || m.status === "awaiting_approval");
    const continuing =
      !input.attachments?.length &&
      isContinueDirective(input.text) &&
      (busy ||
        room.status === "paused_rate_limit" ||
        room.status === "paused_stagnant" ||
        resolveTeamCheckpoint(members, this.store.listCalls(room.roomId)).blockedMembers.some((m) =>
          needsTurnObservation(this.store, room, m),
        ));
    const msg = this.store.appendMessage(room.roomId, {
      roomId: room.roomId,
      messageId: input.clientMessageId ?? makeId("tmsg"),
      partIndex: room.partIndex,
      envelope: "invite",
      senderType: "user",
      senderName: "你",
      text: input.text,
      mentions: parsedMentions.displayTokens,
      ...(continuing ? { meta: { kind: "checkpoint_continue" } } : {}),
      attachments: input.attachments ?? [],
      createdAt: this.nowFn(),
    });
    this.notifyRoom(room.roomId, "message");

    // 已受理却中断跟踪时群也可能为空闲。续跑须先走原断点，不能交给管理员重新拆分。
    if (continuing) {
      const accepted =
        !busy &&
        room.status !== "running" &&
        (await this.controlRoom({ action: "resumeCheckpoint", roomId: room.roomId })).room
          .status === "running";
      if (!accepted)
        this.appendSystemEvent(room, "当前断点暂不可用，未重试。请等成员执行结束后再继续。");
      return {
        roomId: room.roomId,
        messageId: msg.messageId,
        seq: msg.seq,
        resumedCheckpoint: accepted,
        invitedMemberIds: [],
      };
    }

    const targets =
      parsedMentions.memberIds.length > 0
        ? members.filter((m) => parsedMentions.memberIds.includes(m.memberId))
        : room.adminMemberId
          ? members.filter((m) => m.memberId === room.adminMemberId)
          : members.slice(0, 1);

    const refreshed = this.store.getRoom(room.roomId)!;
    this.store.updateRoom({
      ...refreshed,
      status: "running",
      stagnantCount: refreshed.status === "paused_stagnant" ? 0 : refreshed.stagnantCount,
      updatedAt: this.nowFn(),
    });
    this.notifyRoom(room.roomId, "updated");

    void this.deletion.track(room.roomId, this.runInvitedMembers(room.roomId, targets, msg.seq));
    return {
      roomId: room.roomId,
      messageId: msg.messageId,
      seq: msg.seq,
      resumedCheckpoint: false,
      invitedMemberIds: targets.map((t) => t.memberId),
    };
  }

  private async runInvitedMembers(
    roomId: string,
    targets: readonly TeamMember[],
    inviteSeq: number,
  ): Promise<void> {
    await Promise.all(
      targets.map((member) => this.executeMemberTurn(roomId, member.memberId, { inviteSeq })),
    );
    this.settleRoomIdleStatus(roomId);
  }

  private executeMemberTurn(
    roomId: string,
    memberId: string,
    context: MemberTurnDispatchContext,
  ): Promise<void> {
    if (this.deletion.isStopping(roomId)) return Promise.resolve();
    // 各窗口的 CLI 驻留状态互不相通。派发前登记回合，阻止另一窗口抢先删除。
    const release = this.store.tryEnterRoomTurn(roomId, memberId);
    if (!release) return Promise.resolve();
    return this.deletion.track(
      roomId,
      runSingleMemberTurn(
        {
          store: this.store,
          runner: this.runner,
          activeAbortByKey: this.deletion.activeAbortByKey,
          nowFn: this.nowFn,
          notifyRoom: this.notifyRoom,
          setLiveTurn: this.setLiveTurn,
          clearLiveTurn: this.clearLiveTurn,
          appendSystemEvent: this.appendSystemEvent,
          onAdminDelegations: (rid, caller, delegations) =>
            this.dispatchDelegatedBatch(rid, caller, delegations, context.completedSiblingCalls),
        },
        roomId,
        memberId,
        context,
      ).finally(release),
    );
  }

  private async dispatchDelegatedBatch(
    roomId: string,
    caller: TeamMember,
    delegations: ReadonlyArray<{ to: string; goal: string; taskTitle?: string }>,
    completed: readonly TeamCall[] = [],
  ): Promise<void> {
    const room = this.store.getRoom(roomId);
    if (!room) return;
    const members = this.store.listMembers(roomId);
    const activeCalls = this.store
      .listCalls(roomId)
      .filter((call) => call.status === "running" || call.status === "queued");
    const batchId = makeId("batch");
    const createdCalls: TeamCall[] = [];
    const now = this.nowFn();

    for (const item of delegations) {
      const check = checkDelegation(
        caller,
        item,
        members,
        [...activeCalls, ...createdCalls],
        completed,
      );
      if (!check.target) {
        this.appendSystemEvent(room, check.error, {
          kind: check.cycle ? "cycle_blocked" : "delegate_rejected",
        });
        continue;
      }
      const { target } = check;
      const call: TeamCall = {
        callId: makeId("call"),
        roomId,
        batchId,
        callerMemberId: caller.memberId,
        targetMemberId: target.memberId,
        goal: item.goal,
        status: "running",
        attempt: 1,
        startedAt: now,
      };
      this.store.upsertCall(call, item.taskTitle);
      createdCalls.push(call);
    }

    if (createdCalls.length === 0) return;
    this.notifyRoom(roomId, "updated");

    await Promise.all(
      createdCalls.map((call) =>
        this.executeMemberTurn(roomId, call.targetMemberId, { assignedCall: call }),
      ),
    );
    if (
      !this.deletion.isStopping(roomId) &&
      this.store.getRoom(roomId)?.partIndex === room.partIndex
    )
      await this.settleBatchBarrier(roomId, batchId, caller.memberId);
  }

  private async settleBatchBarrier(
    roomId: string,
    batchId: string,
    callerMemberId: string,
    observeOnly = false,
  ): Promise<void> {
    if (this.deletion.isStopping(roomId)) return;
    const room = this.store.getRoom(roomId);
    if (!room) return;
    const batchCalls = this.store.listCalls(roomId).filter((c) => c.batchId === batchId);
    if (batchCalls.length === 0) return;

    const hasBlocked = batchCalls.some(
      (c) => c.status === "rate_limited" || c.status === "failed" || c.status === "paused",
    );
    if (hasBlocked) {
      const hasRateLimited = batchCalls.some((c) => c.status === "rate_limited");
      this.store.updateRoom({
        ...room,
        status: hasRateLimited ? "paused_rate_limit" : "idle",
        updatedAt: this.nowFn(),
      });
      this.notifyRoom(roomId, "updated");
      return;
    }

    // 检查迟到结果只收口既有任务，不能启动新的管理员汇总轮次。
    if (observeOnly || batchCalls.some((c) => c.status !== "done"))
      return this.notifyRoom(roomId, "updated");
    const sig = computeProgressSignature(batchCalls);
    const nextStagnant =
      room.lastProgressSignature && room.lastProgressSignature === sig ? room.stagnantCount + 1 : 0;
    if (nextStagnant >= STAGNANT_PAUSE_LIMIT) {
      this.store.updateRoom({
        ...room,
        status: "paused_stagnant",
        stagnantCount: nextStagnant,
        lastProgressSignature: sig,
        updatedAt: this.nowFn(),
      });
      this.appendSystemEvent(
        room,
        "检测到连续 3 轮委派无实质进展，已自动暂停群委派链。核对后可点击「继续」或输入「继续」恢复。",
        { kind: "stagnant_paused" },
        {
          kind: "stagnant_paused",
          roomId,
          roomName: room.name,
          summary: "连续 3 轮无实质进展，群已自动暂停等待确认",
        },
      );
      return;
    }

    this.store.updateRoom({
      ...room,
      stagnantCount: nextStagnant,
      lastProgressSignature: sig,
      updatedAt: this.nowFn(),
    });
    await this.executeMemberTurn(roomId, callerMemberId, {
      completedSiblingCalls: batchCalls.filter((c) => c.status === "done"),
    });
  }

  private buildControlDeps() {
    return {
      store: this.store,
      runner: this.runner,
      approvalFlights: this.approvalFlights,
      isStopping: this.deletion.isStopping.bind(this.deletion),
      activeAbortByKey: this.deletion.activeAbortByKey,
      nowFn: this.nowFn,
      appendSystemEvent: this.appendSystemEvent,
      executeMemberTurn: this.executeMemberTurn.bind(this),
      settleBatchBarrier: this.settleBatchBarrier.bind(this),
      settleRoomIdleStatus: this.settleRoomIdleStatus.bind(this),
    };
  }

  controlRoom(input: TeamRoomControlInput): Promise<TeamRoomSnapshot> {
    return handleControlRoom(this.buildControlDeps(), input);
  }

  private settleRoomIdleStatus(roomId: string): void {
    if (this.deletion.isStopping(roomId)) return;
    const room = this.store.getRoom(roomId);
    if (!room || room.status !== "running") return;
    const members = this.store.listMembers(roomId);
    if (members.some((m) => m.status === "working" || m.status === "awaiting_approval")) return;
    const anyRateLimited = members.some((m) => m.status === "rate_limited");
    this.store.updateRoom({
      ...room,
      status: anyRateLimited ? "paused_rate_limit" : "idle",
      updatedAt: this.nowFn(),
    });
    this.notifyRoom(roomId, "updated");
  }
}
