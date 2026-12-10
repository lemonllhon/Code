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

export const messageInlineCodeClassName =
  "mx-0.5 rounded-md border border-chat-inline-code-border bg-chat-inline-code-bg px-1.5 py-0.5 font-mono text-ui-sm text-chat-inline-code-fg box-decoration-clone [overflow-wrap:anywhere]";

/**
 * 超长无空格行内代码（如 40/64 位哈希、长路径、长标识符）若按整体词边界换行，
 * 会在当前行剩余宽度不足以塞下整颗胶囊时整块跳到下一行，造成行尾大面积留白。
 * 短胶囊（如 `v6.0.9`、`L-GO`、`package.json`）保持整体不拆碎；超长连续 token 启用 break-all，
 * 配合 box-decoration-clone 让折行处上下两段都保留完整圆角与边框。
 */
export function shouldBreakLongInlineCode(text: string): boolean {
  return /\S{26,}/u.test(text.trim());
}
