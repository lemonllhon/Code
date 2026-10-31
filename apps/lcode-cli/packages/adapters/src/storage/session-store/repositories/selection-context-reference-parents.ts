import type { MessageWithParts } from "@lcode/contracts";

/** 只补继承历史的结构引用，不回查或恢复活动分支已排除的用户正文。 */
export function completeSelectionContextReferenceParents(
  messages: MessageWithParts[],
): MessageWithParts[] {
  const ids = new Set(messages.map((message) => message.info.id));
  const result: MessageWithParts[] = [];
  for (const message of messages) {
    const info = message.info;
    if (info.role === "assistant" && info.parentID && !ids.has(info.parentID)) {
      // 原因：历史 rewind 可以保留 assistant，却不保留其原输入；直接 strict clone 会使已提交的副屏无法恢复。
      // 空锚点只承接 child-local parentID，不能把已撤回正文放回模型上下文，也不能指向另一条真实输入。
      result.push({
        info: {
          id: info.parentID,
          sessionID: info.sessionID,
          role: "user",
          agent: info.agent,
          time: { created: info.time.created },
          synthetic: true,
          visibility: "model-only",
          semantics: {
            origin: "migration",
            kind: "system_reminder",
            uiVisibility: "hidden",
            providerVisibility: "hidden",
            transcriptVisibility: "hidden",
          },
          metadata: { selectionContextReferenceParent: true },
        },
        parts: [],
      });
      ids.add(info.parentID);
    }
    result.push(message);
  }
  return result;
}
