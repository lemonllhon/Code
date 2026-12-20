import type { ITeamChatService } from "./contract.js";

export async function exampleTeamChatFlow(service: ITeamChatService): Promise<void> {
  const draft = await service.parseQuickTeam({
    prompt: "给 zcode-full 拉个前后端+审查小队，后端用 DeepSeek，审查用 Claude",
    projects: [],
    roles: [],
    models: [],
  });
  const room = await service.createRoom({
    name: draft.roomName,
    project: draft.project,
    members: draft.members,
  });
  await service.sendMessage({
    roomId: room.room.roomId,
    text: "请先对齐接口方案再并行实现。",
  });
}
