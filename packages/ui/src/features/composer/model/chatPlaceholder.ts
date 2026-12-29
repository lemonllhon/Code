type ChatPlaceholderMessageKey =
  | "chat.placeholder.newTask"
  | "chat.placeholder.newTaskMobile"
  | "chat.placeholder.followUpAsk"
  | "chat.placeholder.followUpQueue";

export function resolveChatPlaceholderKey(options: {
  hasHistoryMessages: boolean;
  isTaskProcessing: boolean;
  compactNewTask?: boolean;
  /** 已有会话冷切换/重连尚无首份快照时，避免误判为新任务空草稿而闪出 newTask。 */
  isKnownSessionConnecting?: boolean;
}): ChatPlaceholderMessageKey {
  const {
    compactNewTask = false,
    hasHistoryMessages,
    isTaskProcessing,
    isKnownSessionConnecting = false,
  } = options;

  // 按语义分流：
  // 1) 无历史（且并非正在连接已有会话） -> newTask
  // 2) 有历史或正在连接已有会话且空闲 -> followUpAsk
  // 3) 有历史且处理中 -> followUpQueue
  if (!hasHistoryMessages && !isKnownSessionConnecting) {
    return compactNewTask ? "chat.placeholder.newTaskMobile" : "chat.placeholder.newTask";
  }

  return isTaskProcessing ? "chat.placeholder.followUpQueue" : "chat.placeholder.followUpAsk";
}
