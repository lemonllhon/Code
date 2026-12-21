import type { Event } from "@lcode/rpc";
import {
  ServiceChannels,
  type CreateTeamRoomInput,
  type ListTeamMemoriesInput,
  type ParseQuickTeamInput,
  type QuickTeamDraft,
  type SendTeamMessageInput,
  type TeamChatChangeEvent,
  type TeamMemoryEntry,
  type TeamMessageReceipt,
  type TeamRoomControlInput,
  type TeamRoomDeletionPreview,
  type TeamRoomListFilter,
  type TeamRoomMutation,
  type TeamRoomSnapshot,
  type TeamRoomSnapshotRequest,
  type TeamRoomSummary,
} from "@lcode/shared";
import { createServiceDescriptor } from "#src/di/descriptors.js";

/**
 * 团队群聊（Team Chat）权威协调服务契约。
 * 唯一持有群元数据、三态零回声消息账本、并发委派屏障、群 Goal、群任务板、
 * 群/角色记忆与群审批状态；Desktop 实时流与手机 Web 补缺共用同一快照与序列号。
 */
export interface ITeamChatService {
  listRooms(filter?: TeamRoomListFilter): Promise<TeamRoomSummary[]>;
  /** afterSeq 仅过滤消息。每次快照都包含当前成员进度，含本轮可选的最近工具摘要。 */
  getRoomSnapshot(request: TeamRoomSnapshotRequest): Promise<TeamRoomSnapshot | null>;
  createRoom(input: CreateTeamRoomInput): Promise<TeamRoomSnapshot>;
  parseQuickTeam(input: ParseQuickTeamInput): Promise<QuickTeamDraft>;
  previewRoomDeletion(input: { roomId: string }): Promise<TeamRoomDeletionPreview>;
  mutateRoom(input: TeamRoomMutation): Promise<TeamRoomSnapshot | null>;
  sendMessage(input: SendTeamMessageInput): Promise<TeamMessageReceipt>;
  controlRoom(input: TeamRoomControlInput): Promise<TeamRoomSnapshot>;
  listMemories(input: ListTeamMemoriesInput): Promise<TeamMemoryEntry[]>;
  onDidChange: Event<TeamChatChangeEvent>;
}

export const ITeamChatService = createServiceDescriptor<ITeamChatService>(ServiceChannels.TeamChat);
