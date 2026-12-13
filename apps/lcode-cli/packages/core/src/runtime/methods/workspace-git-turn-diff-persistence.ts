import {
  SESSION_ENTRY_WORKSPACE_GIT_TURN_DIFF,
  SessionEventType,
  createSessionEvent,
  traceContextToLogContext,
  type MessageId,
  type SessionEntryInfo,
  type SessionEvent,
  type SessionId,
  type TraceContext,
  type TraceId,
  type TurnFileChangeSummary,
  type TurnId,
} from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";

interface PersistedWorkspaceGitTurnDiffEnvelope {
  eventId: string;
  payload: {
    fileChanges: TurnFileChangeSummary;
    targetMessageId?: string;
  };
  sequenceNumber: number;
  traceId: string;
  turnId?: string;
}

export async function persistWorkspaceGitTurnDiffEntry(
  runtime: AgentRuntimeInternal,
  event: SessionEvent,
  targetMessageId: MessageId | undefined,
  fileChanges: TurnFileChangeSummary | undefined,
  traceContext: TraceContext,
): Promise<void> {
  if (!runtime.sessionStore?.saveSessionEntry || !fileChanges) return;
  const hasGitTurnDiff = fileChanges.items.some((item) => item.provenance === "git_turn_diff");
  if (!hasGitTurnDiff) return;

  try {
    const timestamp = event.timestamp.getTime();
    const resolvedTarget = targetMessageId ? String(targetMessageId) : fileChanges.targetMessageId;
    await runtime.sessionStore.saveSessionEntry({
      id: `workspace-git-turn-diff:${String(event.turnId ?? event.id)}`,
      sessionID: event.sessionId,
      type: SESSION_ENTRY_WORKSPACE_GIT_TURN_DIFF,
      time: { created: timestamp, updated: timestamp },
      data: {
        eventId: String(event.id),
        payload: {
          fileChanges: {
            ...fileChanges,
            ...(resolvedTarget ? { targetMessageId: resolvedTarget } : {}),
          },
          ...(resolvedTarget ? { targetMessageId: resolvedTarget } : {}),
        },
        sequenceNumber: event.sequenceNumber,
        traceId: String(event.traceId),
        ...(event.turnId ? { turnId: String(event.turnId) } : {}),
      } satisfies PersistedWorkspaceGitTurnDiffEnvelope,
    });
  } catch (error) {
    runtime.logger?.warn("Failed to persist workspace git turn diff summary", {
      ...traceContextToLogContext(traceContext),
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "git_turn_diff.persist.failed",
      module: "core.runtime",
      status: "failed",
    });
  }
}

export function appendGitTurnDiffEventsFromSessionEntries(
  sessionId: SessionId,
  entries: readonly SessionEntryInfo[],
  events: SessionEvent[],
): void {
  const existingModelCompleteTurns = new Set(
    events.flatMap((event) => {
      if (event.type !== SessionEventType.ModelComplete) return [];
      const payload = event.payload as { fileChanges?: TurnFileChangeSummary } | undefined;
      if (!payload?.fileChanges) return [];
      return [
        ...(event.turnId ? [`turn:${String(event.turnId)}`] : []),
        ...(payload.fileChanges.targetMessageId
          ? [`msg:${payload.fileChanges.targetMessageId}`]
          : []),
      ];
    }),
  );

  const gitEntries = entries
    .filter((entry) => entry.type === SESSION_ENTRY_WORKSPACE_GIT_TURN_DIFF)
    .sort((left, right) => left.time.created - right.time.created);

  for (const entry of gitEntries) {
    const record =
      typeof entry.data === "object" && entry.data !== null && !Array.isArray(entry.data)
        ? (entry.data as Record<string, unknown>)
        : null;
    if (
      !record ||
      typeof record.eventId !== "string" ||
      typeof record.sequenceNumber !== "number" ||
      typeof record.traceId !== "string" ||
      typeof record.payload !== "object" ||
      record.payload === null
    ) {
      continue;
    }
    const payloadRecord = record.payload as {
      fileChanges?: TurnFileChangeSummary;
      targetMessageId?: unknown;
    };
    if (!payloadRecord.fileChanges || !Array.isArray(payloadRecord.fileChanges.items)) {
      continue;
    }
    const turnId = typeof record.turnId === "string" ? record.turnId : undefined;
    const targetMessageId =
      typeof payloadRecord.targetMessageId === "string"
        ? payloadRecord.targetMessageId
        : payloadRecord.fileChanges.targetMessageId;
    if (
      (turnId && existingModelCompleteTurns.has(`turn:${turnId}`)) ||
      (targetMessageId && existingModelCompleteTurns.has(`msg:${targetMessageId}`))
    ) {
      continue;
    }
    const fileChanges: TurnFileChangeSummary = {
      ...payloadRecord.fileChanges,
      ...(targetMessageId ? { targetMessageId } : {}),
    };
    const event = createSessionEvent(
      SessionEventType.ModelComplete,
      sessionId,
      {
        content: "",
        fileChanges,
        querySource: "main_turn",
        stopReason: "stop",
        toolCallCount: 0,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      },
      {
        traceId: record.traceId as TraceId,
        ...(turnId ? { turnId: turnId as TurnId } : {}),
      },
    );
    event.id = record.eventId as SessionEvent["id"];
    event.timestamp = new Date(entry.time.created);
    event.sequenceNumber = record.sequenceNumber;
    if (turnId) existingModelCompleteTurns.add(`turn:${turnId}`);
    if (targetMessageId) existingModelCompleteTurns.add(`msg:${targetMessageId}`);
    events.push(event);
  }
}
