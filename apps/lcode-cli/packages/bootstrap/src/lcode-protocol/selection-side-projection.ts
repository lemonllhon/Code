import type { MessageWithParts, SessionInfo } from "@lcode/contracts";

/** 模型完整上下文不变；这里只派生辅助对话自身的界面/执行历史。 */
export function selectionSideChatProjectionMessages(
  messages: MessageWithParts[],
  session: Pick<SessionInfo, "id" | "taskType"> | null | undefined,
): MessageWithParts[] {
  if (session?.taskType !== "selection_side_chat") return messages;
  return messages.filter((message) => {
    const origin = message.info.metadata?.forkOrigin;
    if (!origin || typeof origin !== "object" || Array.isArray(origin)) return true;
    const sourceSessionId = (origin as { sessionId?: unknown }).sessionId;
    // 原因：model-only 的继承后台通知仍可触发冷恢复通知轮；可见性标签不能代替执行事实归属。
    // 按持久类型和原始 fork provenance 排除父事实，不检查正文，也不关闭 child 自己的通知。
    return (
      typeof sourceSessionId !== "string" ||
      !sourceSessionId.trim() ||
      sourceSessionId === String(session.id)
    );
  });
}
