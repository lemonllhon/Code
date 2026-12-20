import { isTeamChatInternalSessionTitle } from "@lcode/shared";

const hiddenInternalSessionIds = new Set<string>();

/**
 * 登记团队群聊等内部子会话 ID，防止其混入侧栏普通任务列表、全文索引与未读红点。
 */
export function registerHiddenInternalSessionId(sessionId?: string | null): void {
  const normalized = sessionId?.trim();
  if (normalized) {
    hiddenInternalSessionIds.add(normalized);
  }
}

export function isHiddenInternalSession(sessionId?: string | null, title?: string | null): boolean {
  if (sessionId && hiddenInternalSessionIds.has(sessionId)) {
    return true;
  }
  return isTeamChatInternalSessionTitle(title);
}

export function isVisibleTaskMeta(meta: { taskId: string; title?: string | null }): boolean {
  return !isHiddenInternalSession(meta.taskId, meta.title);
}

export function isVisibleSessionSummary(summary: {
  sessionId: string;
  title?: string | null;
  phase?: string;
}): boolean {
  return summary.phase !== "draft" && !isHiddenInternalSession(summary.sessionId, summary.title);
}
