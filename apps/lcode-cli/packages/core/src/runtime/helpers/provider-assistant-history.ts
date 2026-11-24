import type { ModelInputMessage } from "../../agent/message-history.js";
import { AssistantParagraphIndex } from "../../context/assistant-paragraph-index.js";
import {
  projectAssistantProse,
  type AssistantMarkdownState,
} from "../../context/assistant-prose.js";

/** 单次请求的纯派生视图；闭合状态由协议事实决定，不能把 attachment 当成新一轮。 */
export function projectHistoricalAssistantReplies(
  messages: readonly ModelInputMessage[],
  latestRealUserIndex: number,
  protectedIndices: ReadonlySet<number> = new Set(),
): { messages: ModelInputMessage[]; diagnostics: AssistantParagraphIndex["diagnostics"] } {
  const index = new AssistantParagraphIndex();
  const closed = completedAssistantIndices(messages, latestRealUserIndex, protectedIndices);
  const renderers = messages.map((message, messageIndex) => {
    if (!closed.has(messageIndex) || message.opaqueContextTokens !== undefined)
      return () => message;
    const markdown: AssistantMarkdownState = {};
    let hasProse = false;
    const projectText = (text: string, blockIndex: number) => {
      const projection = projectAssistantProse(
        text,
        `${messageIndex + 1}.${blockIndex + 1}`,
        index,
        markdown,
      );
      hasProse ||= projection.hasProse;
      return projection.render;
    };
    const renderContent =
      typeof message.content === "string"
        ? projectText(message.content, 0)
        : (() => {
            const blocks = message.content.map((block, blockIndex) => {
              const render =
                block.type === "text" ? projectText(block.text, blockIndex) : undefined;
              return () => (block.type === "text" && render ? { ...block, text: render() } : block);
            });
            return () => blocks.map((render) => render());
          })();
    // 模型会照抄历史正文的标题，单独展示来源规则避免每轮工具续接再添一层。
    // 消息仍保留 assistant 角色，原条目归属由请求投影维护。
    if (hasProse) index.diagnostics.projectedMessageCount++;
    return () => ({ ...message, content: renderContent() });
  });
  const projected = renderers.map((render) => render());
  return { messages: projected, diagnostics: index.diagnostics };
}

function completedAssistantIndices(
  messages: readonly ModelInputMessage[],
  latestRealUserIndex: number,
  protectedIndices: ReadonlySet<number>,
): Set<number> {
  const closed = new Set<number>();
  if (latestRealUserIndex < 0) return closed;
  const results = new Set<string>();
  let laterAssistant = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === "tool" && message.toolCallId) results.add(message.toolCallId);
    if (message.role !== "assistant") continue;
    const settled = message.toolCalls?.length
      ? message.toolCalls.every((call) => results.has(call.id))
      : i < latestRealUserIndex || laterAssistant;
    if (settled && !protectedIndices.has(i)) closed.add(i);
    results.clear();
    laterAssistant = true;
  }
  return closed;
}
