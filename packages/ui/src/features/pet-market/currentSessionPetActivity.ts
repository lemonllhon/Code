import type { ConversationStoreState } from "@/features/conversation/timeline/conversationProjectionStore.js";
import type { PetExpression } from "./PetSprite.js";

/** 宠物跟随当前 pane 的权威快照；工作区优先任务会把别的会话等待/完成误当成当前状态。 */
export function currentSessionPetActivity(
  sessionId: string | null,
  projection: Pick<ConversationStoreState, "status" | "snapshot">,
): PetExpression {
  const { snapshot, status } = projection;
  // 换会话时 lease 可能尚未切换，断线时也会保留旧快照；两者都不能继续驱动奔跑。
  if (!sessionId || snapshot?.sessionId !== sessionId) return "idle";
  if (status !== "live") return "offline";
  if (snapshot.pendingInteractions.length) return "needsInput";
  switch (snapshot.control.phase) {
    case "prewarming":
    case "running":
      return "running";
    case "completedSuccess":
      return "ready";
    case "error":
      return "error";
    default:
      return "idle";
  }
}
