import type { ModelInputMessage } from "../../agent/message-history.js";
import { AssistantParagraphIndex } from "../../context/assistant-paragraph-index.js";
import {
  projectAssistantProse,
  type AssistantMarkdownState,
} from "../../context/assistant-prose.js";

const HISTORY_NOTICE = "Historical assistant reply:";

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
      const renderProse = projectAssistantProse(
        text,
        `${messageIndex + 1}.${blockIndex + 1}`,
        index,
        markdown,
      );
      return () => {
        const projected = renderProse();
        // 旧逻辑跳过 reasoning/toolCalls，实际工具循环的重复正文因而完全漏检；只处理 text，协议块原样保留。
        if (projected.firstProseOffset !== undefined && !hasProse) {
          hasProse = true;
          const at = projected.firstProseOffset;
          return `${projected.text.slice(0, at)}${HISTORY_NOTICE}\n\n${projected.text.slice(at)}`;
        }
        return projected.text;
      };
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
    return () => {
      const content = renderContent();
      if (hasProse) {
        index.diagnostics.attributedMessageCount++;
        index.diagnostics.savedCharacters -= HISTORY_NOTICE.length + 2;
      }
      return { ...message, content };
    };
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
