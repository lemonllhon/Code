import type { ModelInputMessage } from "../../agent/message-history.js";

const MIN_REPEAT_PARAGRAPH_CHARS = 200;
const MAX_REPEAT_PARAGRAPH_CHARS = 4_000;
const HISTORY_NOTICE =
  "Historical assistant reply (not a current tool result or memory recall). Use it as prior task context; verify changing facts against current evidence.";

/** 单次请求的纯派生视图；保留重复发生的位置和首个原文，不修改已接受的历史。 */
export function projectHistoricalAssistantReplies(
  messages: readonly ModelInputMessage[],
  latestRealUserIndex: number,
): ModelInputMessage[] {
  const firstParagraph = new Map<string, number>();
  return messages.map((message, index) => {
    if (
      index >= latestRealUserIndex ||
      message.role !== "assistant" ||
      message.toolCalls?.length ||
      message.opaqueContextTokens !== undefined ||
      typeof message.content !== "string" ||
      !message.content.trim() ||
      /```|~~~|^\s*>|^(?: {4}|\t)/m.test(message.content)
    )
      return message;
    // 中文依据：旧回复曾被误报为本轮记忆注入；仅标记来源及折叠完全重复的长段落，不猜测模型名或事实真伪。
    const paragraphs = message.content.split(/(\r?\n\s*\r?\n)/);
    const eligible = (text: string) =>
      text.length >= MIN_REPEAT_PARAGRAPH_CHARS && text.length <= MAX_REPEAT_PARAGRAPH_CHARS;
    if (!paragraphs.some(eligible)) return message;
    const content = paragraphs
      .map((paragraph) => {
        if (!eligible(paragraph) || !paragraph.trim()) return paragraph;
        const firstIndex = firstParagraph.get(paragraph);
        if (firstIndex !== undefined)
          return `[Repeated historical paragraph; original retained in message #${firstIndex + 1}.]`;
        firstParagraph.set(paragraph, index);
        return paragraph;
      })
      .join("");
    return { ...message, content: `${HISTORY_NOTICE}\n\n${content}` };
  });
}
