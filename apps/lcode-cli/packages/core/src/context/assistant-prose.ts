import type { AssistantParagraphIndex } from "./assistant-paragraph-index.js";

export interface AssistantMarkdownState {
  fence?: { character: string; length: number };
}

/** 在结构化 text 块之间传递围栏状态；不能因同消息含代码而漏掉所有普通正文。 */
export function projectAssistantProse(
  text: string,
  source: string,
  index: AssistantParagraphIndex,
  state: AssistantMarkdownState,
): () => { text: string; firstProseOffset?: number } {
  let paragraphNumber = 0;
  const chunks = text.split(/(\r?\n[ \t]*\r?\n)/u).map((paragraph) => {
    if (!paragraph.trim()) {
      return { text: paragraph };
    }
    paragraphNumber++;
    let protectedParagraph = state.fence !== undefined;
    for (const line of paragraph.split(/\r?\n/u)) {
      if (state.fence) {
        protectedParagraph = true;
        const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(line)?.[1];
        if (closing?.[0] === state.fence.character && closing.length >= state.fence.length)
          delete state.fence;
      } else {
        const opening = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
        if (opening) {
          state.fence = { character: opening[0]!, length: opening.length };
          protectedParagraph = true;
        }
        if (/^(?: {0,3}>| {4}|\t)/u.test(line)) protectedParagraph = true;
      }
    }
    if (protectedParagraph) {
      return { text: paragraph };
    }
    const reference = `${source}.${paragraphNumber}`;
    return { text: index.project(paragraph, reference), source: reference };
  });
  // 先收齐同请求的引用，再给确有引用的首份原文补锚点；不为每段新增无用标记。
  return () => {
    let firstProseOffset: number | undefined;
    let content = "";
    for (const chunk of chunks) {
      if (chunk.source) firstProseOffset ??= content.length;
      content += chunk.source
        ? index.retainReferencedOriginal(chunk.text, chunk.source)
        : chunk.text;
    }
    return { text: content, firstProseOffset };
  };
}
