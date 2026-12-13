import {
  SESSION_ENTRY_WORKSPACE_CHECKPOINT,
  SESSION_ENTRY_WORKSPACE_FILE_REWIND,
  RewindScope,
  SessionEventType,
  createSessionEvent,
  parseCheckpointCreatedPayload,
  parseRewindTriggeredPayload,
  traceContextToLogContext,
} from "../deps.js";
import type { SessionEntryInfo, SessionEvent, TraceContext, TraceId, TurnId } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { appendGitTurnDiffEventsFromSessionEntries } from "./workspace-git-turn-diff-persistence.js";

interface PersistedWorkspaceEvent {
  eventId: string;
  payload: unknown;
  sequenceNumber: number;
  traceId: string;
  turnId?: string;
}

/** 仅表示严格回执写入边界失败，不覆盖 runtime 已提交后的通知异常。 */
export class WorkspaceFileRewindReceiptError extends Error {
  constructor(cause: unknown) {
    super(
      `Workspace file rewind receipt failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = "WorkspaceFileRewindReceiptError";
  }
}

export async function persistWorkspaceCheckpointEntry(
  runtime: AgentRuntimeInternal,
  event: SessionEvent,
  traceContext: TraceContext,
): Promise<void> {
  if (!runtime.sessionStore?.saveSessionEntry) return;

  try {
    const timestamp = event.timestamp.getTime();
    await runtime.sessionStore.saveSessionEntry({
      id: `workspace-checkpoint:${String(event.id)}`,
      sessionID: event.sessionId,
      type: SESSION_ENTRY_WORKSPACE_CHECKPOINT,
      time: { created: timestamp, updated: timestamp },
      // checkpoint artifact 已落盘，但内存 eventStore 会随 child runtime 释放；
      // 只保留 artifact 而不持久化关联 payload，冷恢复后的 preview/apply 无法定位该 artifact。
      data: {
        eventId: String(event.id),
        payload: parseCheckpointCreatedPayload(event.payload),
        sequenceNumber: event.sequenceNumber,
        traceId: String(event.traceId),
        ...(event.turnId ? { turnId: String(event.turnId) } : {}),
      } satisfies PersistedWorkspaceEvent,
    });
  } catch (error) {
    runtime.logger?.warn("Failed to persist workspace checkpoint", {
      ...traceContextToLogContext(traceContext),
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "checkpoint.persist.failed",
      module: "core.runtime",
      status: "failed",
    });
  }
}

export async function persistWorkspaceFileRewindEntry(
  runtime: AgentRuntimeInternal,
  event: SessionEvent,
  traceContext: TraceContext,
): Promise<void> {
  if (!runtime.sessionStore?.saveSessionEntry) return;

  const payload = parseRewindTriggeredPayload(event.payload);
  if (payload.scope !== RewindScope.Workspace || payload.reason !== "file_summary_rewind") return;

  try {
    await persistWorkspaceFileRewindEntryStrict(runtime.sessionStore, event);
  } catch (error) {
    runtime.logger?.warn("Failed to persist workspace file rewind", {
      ...traceContextToLogContext(traceContext),
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "workspace_file_rewind.persist.failed",
      module: "core.runtime",
      status: "failed",
    });
  }
}

/** 显式文件命令需要持久回执，不能吞掉失败后把文件改动当成已登记。 */
export async function persistWorkspaceFileRewindEntryStrict(
  store: Pick<import("@lcode/contracts").SessionStorePort, "saveSessionEntry">,
  event: SessionEvent,
): Promise<void> {
  if (!store.saveSessionEntry)
    throw new WorkspaceFileRewindReceiptError(
      new Error("Workspace file rewind persistence is unavailable"),
    );
  const payload = parseRewindTriggeredPayload(event.payload);
  const timestamp = event.timestamp.getTime();
  try {
    await store.saveSessionEntry({
      id: `workspace-file-rewind:${payload.rewindId}`,
      sessionID: event.sessionId,
      type: SESSION_ENTRY_WORKSPACE_FILE_REWIND,
      time: { created: timestamp, updated: timestamp },
      data: {
        eventId: String(event.id),
        payload,
        sequenceNumber: event.sequenceNumber,
        traceId: String(event.traceId),
        ...(event.turnId ? { turnId: String(event.turnId) } : {}),
      } satisfies PersistedWorkspaceEvent,
    });
  } catch (cause) {
    throw new WorkspaceFileRewindReceiptError(cause);
  }
}

export async function restoreWorkspaceCheckpointEntries(
  runtime: AgentRuntimeInternal,
  traceContext: TraceContext,
): Promise<void> {
  if (!runtime.sessionStore?.sessionEntries) return;

  let entries: SessionEntryInfo[];
  try {
    entries = await runtime.sessionStore.sessionEntries({
      sessionID: runtime.sessionId,
      type: SESSION_ENTRY_WORKSPACE_CHECKPOINT,
    });
  } catch (error) {
    runtime.logger?.warn("Failed to read persisted workspace checkpoints", {
      ...traceContextToLogContext(traceContext),
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "checkpoint.restore.read_failed",
      module: "core.runtime",
      status: "failed",
    });
    return;
  }

  const existingCheckpointIds = new Set(
    (await runtime.eventStore.getEvents(runtime.sessionId)).flatMap((event) => {
      if (event.type !== SessionEventType.CheckpointCreated) return [];
      try {
        return [parseCheckpointCreatedPayload(event.payload).checkpointId];
      } catch {
        return [];
      }
    }),
  );
  // 根因：过去在 sort 比较器内反复解析每条 entry（O(N log N)），且逐条 await eventStore.append。
  // 修复依据：先一次性解析并过滤无效 envelope，再排序并通过 appendBatch 合并写入。
  const orderedEntries = entries
    .flatMap((entry) => {
      const data = readPersistedWorkspaceCheckpoint(entry.data);
      return data ? [{ entry, data }] : [];
    })
    .sort(
      (left, right) =>
        left.data.sequenceNumber - right.data.sequenceNumber ||
        left.entry.time.created - right.entry.time.created,
    );

  const eventsToAppend: SessionEvent[] = [];
  for (const { entry, data } of orderedEntries) {
    try {
      const payload = parseCheckpointCreatedPayload(data.payload);
      if (existingCheckpointIds.has(payload.checkpointId)) continue;
      const event = createSessionEvent(
        SessionEventType.CheckpointCreated,
        runtime.sessionId,
        payload,
        {
          traceId: data.traceId as TraceId,
          ...(data.turnId ? { turnId: data.turnId as TurnId } : {}),
        },
      );
      event.timestamp = new Date(entry.time.created);
      event.sequenceNumber = data.sequenceNumber;
      eventsToAppend.push(event);
      existingCheckpointIds.add(payload.checkpointId);
    } catch (error) {
      runtime.logger?.warn("Skipped invalid persisted workspace checkpoint", {
        ...traceContextToLogContext(traceContext),
        entryId: entry.id,
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "checkpoint.restore.invalid_entry",
        module: "core.runtime",
        status: "failed",
      });
    }
  }
  await appendRestoredWorkspaceEvents(runtime, eventsToAppend);
}

export async function restoreWorkspaceFileRewindEntries(
  runtime: AgentRuntimeInternal,
  traceContext: TraceContext,
): Promise<void> {
  if (!runtime.sessionStore?.sessionEntries) return;

  let entries: SessionEntryInfo[];
  try {
    entries = await runtime.sessionStore.sessionEntries({
      sessionID: runtime.sessionId,
      type: SESSION_ENTRY_WORKSPACE_FILE_REWIND,
    });
  } catch (error) {
    runtime.logger?.warn("Failed to read persisted workspace file rewinds", {
      ...traceContextToLogContext(traceContext),
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "workspace_file_rewind.restore.read_failed",
      module: "core.runtime",
      status: "failed",
    });
    return;
  }

  const existingRewindIds = new Set(
    (await runtime.eventStore.getEvents(runtime.sessionId)).flatMap((event) => {
      if (event.type !== SessionEventType.RewindTriggered) return [];
      try {
        return [parseRewindTriggeredPayload(event.payload).rewindId];
      } catch {
        return [];
      }
    }),
  );
  const orderedEntries = entries
    .flatMap((entry) => {
      const data = readPersistedWorkspaceEvent(entry.data);
      return data ? [{ entry, data }] : [];
    })
    .sort(
      (left, right) =>
        left.data.sequenceNumber - right.data.sequenceNumber ||
        left.entry.time.created - right.entry.time.created,
    );

  const eventsToAppend: SessionEvent[] = [];
  for (const { entry, data } of orderedEntries) {
    try {
      const payload = parseRewindTriggeredPayload(data.payload);
      if (
        payload.scope !== RewindScope.Workspace ||
        payload.reason !== "file_summary_rewind" ||
        existingRewindIds.has(payload.rewindId)
      ) {
        continue;
      }
      const event = createSessionEvent(
        SessionEventType.RewindTriggered,
        runtime.sessionId,
        payload,
        {
          traceId: data.traceId as TraceId,
          ...(data.turnId ? { turnId: data.turnId as TurnId } : {}),
        },
      );
      event.timestamp = new Date(entry.time.created);
      event.sequenceNumber = data.sequenceNumber;
      eventsToAppend.push(event);
      existingRewindIds.add(payload.rewindId);
    } catch (error) {
      runtime.logger?.warn("Skipped invalid persisted workspace file rewind", {
        ...traceContextToLogContext(traceContext),
        entryId: entry.id,
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "workspace_file_rewind.restore.invalid_entry",
        module: "core.runtime",
        status: "failed",
      });
    }
  }
  await appendRestoredWorkspaceEvents(runtime, eventsToAppend);
}

async function appendRestoredWorkspaceEvents(
  runtime: AgentRuntimeInternal,
  events: readonly SessionEvent[],
): Promise<void> {
  if (events.length === 0) return;
  if (runtime.eventStore.appendBatch) {
    await runtime.eventStore.appendBatch(events);
    return;
  }
  for (const event of events) {
    await runtime.eventStore.append(event);
  }
}

function readPersistedWorkspaceCheckpoint(value: unknown): PersistedWorkspaceEvent | null {
  return readPersistedWorkspaceEvent(value);
}

/** 同一持久 envelope/严格 payload codec 的只读入口；不 append、不启动 runtime。 */
export function workspaceEventsFromSessionEntries(
  sessionId: import("@lcode/contracts").SessionId,
  entries: readonly SessionEntryInfo[],
  memoryEvents: readonly SessionEvent[] = [],
): SessionEvent[] {
  const events = [...memoryEvents];
  const seen = new Set(
    events.map((event) =>
      event.type === SessionEventType.CheckpointCreated
        ? `checkpoint:${parseCheckpointCreatedPayload(event.payload).checkpointId}`
        : event.type === SessionEventType.RewindTriggered
          ? `rewind:${parseRewindTriggeredPayload(event.payload).rewindId}`
          : String(event.id),
    ),
  );
  // 先过滤出 checkpoint/rewind 再排序，且复用已解析 payload 构造去重 key，避免重复 Zod 校验。
  const workspaceEntries = entries
    .filter(
      (entry) =>
        entry.type === SESSION_ENTRY_WORKSPACE_CHECKPOINT ||
        entry.type === SESSION_ENTRY_WORKSPACE_FILE_REWIND,
    )
    .sort((a, b) => a.time.created - b.time.created);
  for (const entry of workspaceEntries) {
    const data = readPersistedWorkspaceEvent(entry.data);
    if (!data) throw new Error("Invalid persisted workspace event");
    const isCheckpoint = entry.type === SESSION_ENTRY_WORKSPACE_CHECKPOINT;
    const type = isCheckpoint
      ? SessionEventType.CheckpointCreated
      : SessionEventType.RewindTriggered;
    let payload: unknown;
    let dedupeKey: string;
    if (isCheckpoint) {
      const checkpoint = parseCheckpointCreatedPayload(data.payload);
      payload = checkpoint;
      dedupeKey = `checkpoint:${checkpoint.checkpointId}`;
    } else {
      const rewind = parseRewindTriggeredPayload(data.payload);
      if (rewind.scope !== RewindScope.Workspace || rewind.reason !== "file_summary_rewind")
        continue;
      payload = rewind;
      dedupeKey = `rewind:${rewind.rewindId}`;
    }
    if (seen.has(dedupeKey)) continue;
    const event = createSessionEvent(type, sessionId, payload, {
      traceId: data.traceId as TraceId,
      ...(data.turnId ? { turnId: data.turnId as TurnId } : {}),
    });
    event.id = data.eventId as SessionEvent["id"];
    event.timestamp = new Date(entry.time.created);
    event.sequenceNumber = data.sequenceNumber;
    seen.add(dedupeKey);
    events.push(event);
  }
  appendGitTurnDiffEventsFromSessionEntries(sessionId, entries, events);
  return events;
}

function readPersistedWorkspaceEvent(value: unknown): PersistedWorkspaceEvent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (
    typeof data.eventId !== "string" ||
    typeof data.sequenceNumber !== "number" ||
    typeof data.traceId !== "string" ||
    !("payload" in data) ||
    (data.turnId !== undefined && typeof data.turnId !== "string")
  ) {
    return null;
  }
  return data as unknown as PersistedWorkspaceEvent;
}
