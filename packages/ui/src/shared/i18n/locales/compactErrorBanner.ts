export const compactErrorBannerZhCN: Record<string, string> = {
  "chat.error.compactRapidRefillBreaker":
    "自动压缩已停止：上下文连续 3 次在压缩后不足 3 个工具回合内再次写满。可能存在过大的文件、图片或工具输出，请分块读取、减少上下文体积，或新建会话继续。",
};

export const compactErrorBannerEnUS: Record<string, string> = {
  "chat.error.compactRapidRefillBreaker":
    "Autocompact stopped because the context refilled within fewer than 3 tool turns after compaction 3 times in a row. A file, image, or tool output may be too large. Read it in smaller chunks, reduce context size, or start a new session.",
};
