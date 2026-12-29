/**
 * 会话 Markdown 正文排印与主题语义色类定义。
 * 所有主题的 `--color-chat-*` 变量由 `packages/ui/src/styles.css` 统一提供，
 * 聊天、预览面板与工具详情复用 MessageResponse 时共享同一色彩层级。
 */
export const messageLinkClassName =
  "wrap-anywhere text-ui-base font-medium text-chat-link no-underline decoration-dotted underline-offset-4 hover:underline";

export const messageFileLinkClassName =
  "inline-flex max-w-full items-baseline gap-1 align-baseline text-chat-link text-ui-base no-underline decoration-dotted underline-offset-4 hover:underline";

export const messageMarkdownHeadingClassNames = {
  h1: "mt-6 mb-4 text-ui-xl font-semibold text-chat-heading",
  h2: "mt-6 mb-4 text-ui-lg font-semibold text-chat-heading",
  h3: "mt-6 mb-4 text-ui-base font-semibold text-chat-heading",
  h4: "mt-6 mb-4 text-ui-base font-semibold text-chat-heading",
  h5: "mt-6 mb-4 text-ui-base font-medium text-chat-heading",
  h6: "mt-6 mb-4 text-ui-base font-normal text-chat-heading",
} as const;

export const messageStrongClassName = "font-semibold text-chat-strong";

// 原因：此前对 >=26 位连续字符强加 break-all，会把长路径劈成 `[spec` + `s/...` 或把 40 位哈希甩出 `[c1]`。
// 修复依据：仅保留 [overflow-wrap:anywhere] 与 box-decoration-clone，优先整颗胶囊换到下一行，
// 仅当单个 token 超过整行宽度（如窄屏手机）时才在内部折行；水平外边距收紧为 mx-px 以贴合中文标点节奏。
export const messageInlineCodeClassName =
  "mx-px rounded-md border border-chat-inline-code-border bg-chat-inline-code-bg px-1.5 py-0.5 font-mono text-ui-sm text-chat-inline-code-fg box-decoration-clone [overflow-wrap:anywhere]";
