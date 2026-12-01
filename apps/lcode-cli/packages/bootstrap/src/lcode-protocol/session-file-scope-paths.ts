import {
  RewindScope,
  SESSION_ENTRY_WORKSPACE_CHECKPOINT,
  SESSION_ENTRY_WORKSPACE_FILE_REWIND,
  SessionEventType,
  createRootTraceContext,
  parseCheckpointCreatedPayload,
  parseRewindTriggeredPayload,
  selectActiveConversationBranch,
  type SessionId,
  type SessionInfo,
  type SessionStorePort,
  type TraceId,
} from "@lcode/contracts";
import { workspaceEventsFromSessionEntries } from "@lcode/core";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";

const MAX_CHECKPOINT_FILE_PATHS_CACHE_ENTRIES = 8_000;
const MAX_PARALLEL_SCOPE_ARTIFACT_READS = 8;

/**
 * 进程级不可变 checkpoint artifact 路径缓存（snapshotRef -> 去重路径列表）。
 *
 * 根因：长会话打开后，手动提交纪要按钮过去在前端串行发 60+ 次 rowsRange 与 120+ 次
 * fileChanges RPC 扫描整段历史，既触发数秒 RPC 风暴，又迫使 CLI 急切解码延迟摘要。
 * 修复依据：workspace checkpoint artifact 按 snapshotRef 不可变落盘；CLI 在单次
 * session/subagents(fileScopeOnly, includeFilePaths) 内仅读 checkpoint/rewind 索引与
 * 轻量 JSON files[].path，并按不可变 ref 有界缓存，避免重复磁盘 I/O 与 diff 重算。
 */
const checkpointFilePathsByRef = new Map<string, readonly string[]>();

function readCachedCheckpointPaths(snapshotRef: string): readonly string[] | undefined {
  const hit = checkpointFilePathsByRef.get(snapshotRef);
  if (!hit) return undefined;
  checkpointFilePathsByRef.delete(snapshotRef);
  checkpointFilePathsByRef.set(snapshotRef, hit);
  return hit;
}

function writeCachedCheckpointPaths(snapshotRef: string, paths: readonly string[]): void {
  checkpointFilePathsByRef.delete(snapshotRef);
  checkpointFilePathsByRef.set(snapshotRef, paths);
  while (checkpointFilePathsByRef.size > MAX_CHECKPOINT_FILE_PATHS_CACHE_ENTRIES) {
    const oldest = checkpointFilePathsByRef.keys().next().value;
    if (oldest === undefined) break;
    checkpointFilePathsByRef.delete(oldest);
  }
}

function extractCheckpointArtifactFilePaths(raw: string): readonly string[] {
  const parsed = JSON.parse(raw) as { files?: unknown } | null;
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.files)) return [];
  const paths = new Set<string>();
  for (const file of parsed.files) {
    if (!file || typeof file !== "object") continue;
    const filePath = (file as { path?: unknown }).path;
    if (typeof filePath === "string" && filePath.length > 0) paths.add(filePath);
  }
  return [...paths];
}

function isWorkspaceCheckpointScope(scope: RewindScope): boolean {
  return scope === RewindScope.Workspace || scope === RewindScope.Both;
}

interface PendingSnapshotRead {
  sessionId: string;
  snapshotRef: string;
  traceId?: string;
}

export async function collectSessionFileScopePaths(options: {
  context: LCodeProtocolAgentServerContext;
  store: SessionStorePort;
  parentSession: SessionInfo;
  fileScopeSessionIds: readonly string[];
}): Promise<string[] | undefined> {
  const { context, store, parentSession, fileScopeSessionIds } = options;
  const collectedPaths = new Set<string>();
  const pendingReads = new Map<string, PendingSnapshotRead>();

  for (const sessionId of new Set(fileScopeSessionIds)) {
    const sid = sessionId as SessionId;
    const session = sessionId === parentSession.id ? parentSession : await store.getSession(sid);
    const liveRecord = context.sessions.get(sessionId);
    const [checkpointEntries, rewindEntries, liveEvents] = await Promise.all([
      store.sessionEntries?.({
        sessionID: sid,
        type: SESSION_ENTRY_WORKSPACE_CHECKPOINT,
      }) ?? Promise.resolve([]),
      store.sessionEntries?.({
        sessionID: sid,
        type: SESSION_ENTRY_WORKSPACE_FILE_REWIND,
      }) ?? Promise.resolve([]),
      liveRecord ? liveRecord.eventStore.getEvents(sid).catch(() => []) : Promise.resolve([]),
    ]);
    const entries =
      rewindEntries.length === 0 ? checkpointEntries : [...checkpointEntries, ...rewindEntries];
    if (entries.length === 0 && liveEvents.length === 0) continue;

    const events = workspaceEventsFromSessionEntries(sid, entries, liveEvents);
    const revertedMessageIds = new Set<string>();
    const revertedCheckpointIds = new Set<string>();
    for (const event of events) {
      if (event.type !== SessionEventType.RewindTriggered) continue;
      const rewind = parseRewindTriggeredPayload(event.payload);
      if (rewind.scope !== RewindScope.Workspace || rewind.reason !== "file_summary_rewind") {
        continue;
      }
      if (rewind.targetMessageId) revertedMessageIds.add(String(rewind.targetMessageId));
      if (rewind.targetCheckpointId) revertedCheckpointIds.add(String(rewind.targetCheckpointId));
    }

    // 仅当该会话存在 conversation revert 时才读取消息列表裁剪活跃分支；常规会话零消息读取。
    let activeMessageIds: Set<string> | null = null;
    if (session?.revert?.targetMessageID) {
      const messages = await store.messages({ sessionID: sid });
      const activeBranch = selectActiveConversationBranch(messages, {
        branchCutAfterMessageId: session.revert.branchCutAfterMessageID,
        rewindCreatedMessageId: session.revert.createdMessageID,
        rewindKeptMessageIds: session.revert.keptMessageIDs,
        rewindTargetMessageId: session.revert.targetMessageID,
      });
      activeMessageIds = new Set(activeBranch.map((message) => String(message.info.id)));
    }

    for (const event of events) {
      if (event.type !== SessionEventType.CheckpointCreated) continue;
      const checkpoint = parseCheckpointCreatedPayload(event.payload);
      if (!isWorkspaceCheckpointScope(checkpoint.scope)) continue;
      const targetMessageId = String(checkpoint.targetMessageId ?? checkpoint.messageId);
      if (
        revertedMessageIds.has(targetMessageId) ||
        revertedCheckpointIds.has(checkpoint.checkpointId)
      ) {
        continue;
      }
      if (activeMessageIds && !activeMessageIds.has(targetMessageId)) continue;
      const cached = readCachedCheckpointPaths(checkpoint.snapshotRef);
      if (cached) {
        for (const filePath of cached) collectedPaths.add(filePath);
        continue;
      }
      if (!pendingReads.has(checkpoint.snapshotRef)) {
        pendingReads.set(checkpoint.snapshotRef, {
          sessionId,
          snapshotRef: checkpoint.snapshotRef,
          traceId: session?.traceID ? String(session.traceID) : undefined,
        });
      }
    }
  }

  if (pendingReads.size === 0) {
    return [...collectedPaths].sort();
  }

  const ports = context.deps.conversationReadPorts;
  const scopedRead = ports?.artifactStore.createScopedTextReader?.();
  const readCheckpointRaw = async (item: PendingSnapshotRead): Promise<string | null> => {
    const trace = createRootTraceContext({
      sessionId: item.sessionId as SessionId,
      ...(item.traceId ? { traceId: item.traceId as TraceId } : {}),
    });
    if (scopedRead) return scopedRead({ uri: item.snapshotRef, trace });
    if (ports) {
      return (await ports.artifactStore.readToolResultArtifact({ uri: item.snapshotRef, trace }))
        .content;
    }
    const record = context.sessions.get(item.sessionId);
    if (record) return (await record.app.readToolResultArtifact(item.snapshotRef)).content;
    if (context.deps.readWorkspaceCheckpointArtifact) {
      return context.deps.readWorkspaceCheckpointArtifact(item.snapshotRef);
    }
    return null;
  };

  const queue = [...pendingReads.values()];
  let unsupportedArtifactRead = false;
  let cursor = 0;
  const workerCount = Math.min(MAX_PARALLEL_SCOPE_ARTIFACT_READS, queue.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < queue.length) {
        const item = queue[cursor];
        cursor += 1;
        if (!item) continue;
        try {
          const raw = await readCheckpointRaw(item);
          if (raw === null) {
            unsupportedArtifactRead = true;
            continue;
          }
          const paths = extractCheckpointArtifactFilePaths(raw);
          writeCachedCheckpointPaths(item.snapshotRef, paths);
          for (const filePath of paths) collectedPaths.add(filePath);
        } catch (error) {
          context.logger?.warn("LCode Protocol session file scope artifact read failed", {
            error: error instanceof Error ? error.message : String(error),
            event: "lcode_protocol.session.file_scope_artifact_read_failed",
            module: "bootstrap.lcode_protocol",
            sessionId: item.sessionId,
            snapshotRef: item.snapshotRef,
          });
        }
      }
    }),
  );

  // 若宿主未提供任何 checkpoint artifact 读取能力，返回 undefined 让客户端平滑回退到旧扫描路径。
  if (unsupportedArtifactRead && collectedPaths.size === 0) return undefined;
  return [...collectedPaths].sort();
}
