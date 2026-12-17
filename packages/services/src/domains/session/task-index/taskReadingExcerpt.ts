import {
  getConversationMessageProjectionPolicy,
  type LCodeMessageWithParts,
  type LCodeTaskMeta,
} from "@lcode/shared";

type Excerpt = NonNullable<LCodeTaskMeta["readingExcerpt"]>;

function unpinShortExcerpt(value: string): string {
  // 原因：从超长助手回复执行 slice(0, 640) 得到的 V8 SlicedString 会长期驻留在侧栏任务行缓存中并钉住整段父字符串。
  // 修复依据：对非空短摘要执行一次 UTF-8 往返扁平化，切断对大父串的底层引用。
  return value.length > 0 ? Buffer.from(value, "utf8").toString("utf8") : "";
}

export function taskIndexVisibleText(message: LCodeMessageWithParts, limit: number): string {
  // 工作流追加的引擎说明以及合成/忽略片段不属于用户输入的正文。
  const epilogue = message.info.role === "user" ? message.info.metadata?.epilogueStart : undefined;
  const end = typeof epilogue === "number" ? Math.min(limit, Math.max(0, epilogue)) : limit;
  if (message.info.role === "assistant") {
    // 同一消息可跨工具写多段进度。选最后一段可见正文，与任务搜索原有的助手语义一致。
    for (let index = message.parts.length - 1; index >= 0; index--) {
      const part = message.parts[index]!;
      if (part.type !== "text" || part.synthetic || part.ignored || !part.text.trim()) continue;
      const sliced = part.text.trimStart().slice(0, end).trimEnd();
      return limit <= 1_024 ? unpinShortExcerpt(sliced) : sliced;
    }
    return "";
  }
  let text = "";
  for (const part of message.parts) {
    if (text.length >= end) break;
    if (part.type !== "text" || part.synthetic || part.ignored) continue;
    text += (text ? "\n" : "") + part.text.slice(0, end - text.length);
  }
  const sliced = text.slice(0, end).trim();
  return limit <= 1_024 ? unpinShortExcerpt(sliced) : sliced;
}

export function recentTaskReadingExcerpt(
  messages: readonly LCodeMessageWithParts[],
): Excerpt | undefined {
  let reply: Excerpt | undefined;
  let parent: string | undefined;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    const policy = getConversationMessageProjectionPolicy(message);
    if (!reply && policy === "visibleAssistant" && message.info.role === "assistant") {
      const text = taskIndexVisibleText(message, 640);
      if (text) {
        reply = { kind: "reply", text };
        parent = message.info.parentMessageId;
      }
    }
    if (policy !== "realUserInput" || message.info.role !== "user") continue;
    const text = taskIndexVisibleText(message, reply ? 240 : 640);
    if (reply)
      return parent === message.info.messageId && text ? { ...reply, request: text } : reply;
    return text ? { kind: "request", text } : undefined;
  }
  return reply;
}
