import type { ExecutionSetSnapshot } from "@lcode/shared";

/** 仅派生原 owner 的完整会话集合；已释放/归档不等于正文已删除，也不代表进程运行状态。 */
export function executionSetManagementSessions(snapshot: ExecutionSetSnapshot) {
  const sessions = new Map<
    string,
    { sessionId: string; status: "attaching" | "attached" | "released" | "archived" }
  >();
  for (const session of snapshot.sessions) sessions.set(session.sessionId, session);
  for (const sessionId of snapshot.archiveSessionIds ?? [])
    if (!sessions.has(sessionId)) sessions.set(sessionId, { sessionId, status: "archived" });
  return [...sessions.values()];
}
