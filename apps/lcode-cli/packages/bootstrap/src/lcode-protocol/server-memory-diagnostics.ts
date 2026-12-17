import { parseConversationTopic } from "@lcode/shared/lcode-protocol-v4";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";

export function collectResidencySessionIds(params: unknown): string[] {
  if (!params || typeof params !== "object") return [];
  const candidate = params as {
    commands?: unknown;
    composerPrediction?: unknown;
    sessionId?: unknown;
    topic?: unknown;
  };
  const sessionIds = new Set<string>();
  if (typeof candidate.sessionId === "string" && candidate.sessionId.length > 0) {
    sessionIds.add(candidate.sessionId);
  }
  if (candidate.composerPrediction && typeof candidate.composerPrediction === "object") {
    const predictionSessionId = (candidate.composerPrediction as { sessionId?: unknown }).sessionId;
    if (typeof predictionSessionId === "string" && predictionSessionId.length > 0) {
      sessionIds.add(predictionSessionId);
    }
  }
  if (typeof candidate.topic === "string") {
    const topicSessionId = parseConversationTopic(candidate.topic);
    if (topicSessionId) sessionIds.add(topicSessionId);
  }
  if (Array.isArray(candidate.commands)) {
    for (const command of candidate.commands) {
      if (!command || typeof command !== "object") continue;
      const sessionId = (command as { sessionId?: unknown }).sessionId;
      if (typeof sessionId === "string" && sessionId.length > 0) {
        sessionIds.add(sessionId);
      }
    }
  }
  return [...sessionIds];
}

export function isSessionProtectedForExecd(
  context: LCodeProtocolAgentServerContext,
  sessionId?: string,
): boolean {
  if (!sessionId) return false;
  const record = context.sessions.get(sessionId);
  if (!record) return false;
  return (
    context.v4Interactions.hasPendingForSession(sessionId) ||
    (context.v4Gateway?.hasResidencyBlockingCommands(sessionId) ?? false) ||
    record.activeAbortController !== undefined ||
    (record.residencyFinalizationCount ?? 0) > 0 ||
    (record.app.readResidencySnapshot?.().hasResidencyBlockingWork ??
      record.app.runtime.hasResidencyBlockingWork())
  );
}

export function collectServerMemoryDiagnostics(
  context: LCodeProtocolAgentServerContext,
): Record<string, number> {
  let eventRows = 0;
  let eventEvicted = 0;
  let eventTransientRetained = 0;
  for (const record of context.sessions.values()) {
    const stats = record.eventStore.getStats?.();
    eventRows += stats?.events ?? 0;
    eventEvicted += stats?.evictedEvents ?? 0;
    eventTransientRetained += stats?.retainedTransient ?? 0;
  }
  const counters: Record<string, number> = {
    sessions: context.sessions.size,
    eventRows,
    eventEvicted,
    eventTransientRetained,
  };
  const v4 = context.v4Gateway?.collectMemoryDiagnostics();
  if (v4) {
    for (const [key, value] of Object.entries(v4)) {
      counters[`v4.${key}`] = value;
    }
  }
  const execd = context.execdGovernor?.collectMemoryDiagnostics();
  if (execd) {
    Object.assign(counters, execd);
  }
  return counters;
}
