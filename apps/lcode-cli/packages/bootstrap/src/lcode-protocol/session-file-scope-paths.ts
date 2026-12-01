import {
  RewindScope,
  SESSION_ENTRY_WORKSPACE_CHECKPOINT,
  SESSION_ENTRY_WORKSPACE_FILE_REWIND,
  SessionEventType,
  createRootTraceContext,
  selectActiveConversationBranch,
  type SessionEntryInfo,
  type SessionEvent,
  type SessionId,
  type SessionInfo,
  type SessionStorePort,
  type TraceId,
} from "@lcode/contracts";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";

const MAX_CHECKPOINT_FILE_PATHS_CACHE_ENTRIES = 8_000;
const MAX_SCOPE_RESULT_CACHE_ENTRIES = 128;
const MAX_PARALLEL_SCOPE_ARTIFACT_READS = 8;

/**
 * 进程级不可变 checkpoint artifact 路径缓存（snapshotRef -> 去重路径列表）。
 *
 * 根因：长会话打开后，手动提交纪要按钮过去在前端串行发 60+ 次 rowsRange 与 120+ 次
 * fileChanges RPC 扫描整段历史，既触发数秒 RPC 风暴，又迫使 CLI 急切解码延迟摘要。
 * 修复依据：workspace checkpoint artifact 按 snapshotRef 不可变落盘；CLI 在单次
 * session/subagents(fileScopeOnly, includeFilePaths) 内仅单遍轻量提取 checkpoint/rewind 索引与
 * JSON files[].path，并按不可变 ref 有界缓存、分批让出事件循环，避免重复 Zod 校验与主线程阻塞。
 */
const checkpointFilePathsByRef = new Map<string, readonly string[]>();

/**
 * 进程级按严格会话水位建键的 fileScopePaths 有界 LRU 缓存。
 * 根因：存在历史 revert 的超长会话在同一进程内重复请求 fileScopePaths 时，即便全部 artifact
 * 命中缓存，仍会重复解码消息与遍历千级 checkpoint 造成 800ms+ 开销。
 * 修复依据：缓存键包含谱系每个会话的更新时间、revert 锚点、checkpoint/rewind 数量与尾项 ID 及
 * 实时事件数与尾项 ID，任一变化立即失效，且跳过任何 artifact 读取失败的结果。
 */
const fileScopePathsByWatermark = new Map<string, readonly string[]>();

function readCachedScopeResult(key: string): readonly string[] | undefined {
  const hit = fileScopePathsByWatermark.get(key);
  if (!hit) return undefined;
  fileScopePathsByWatermark.delete(key);
  fileScopePathsByWatermark.set(key, hit);
  return hit;
}

function writeCachedScopeResult(key: string, paths: readonly string[]): void {
  fileScopePathsByWatermark.delete(key);
  fileScopePathsByWatermark.set(key, paths);
  while (fileScopePathsByWatermark.size > MAX_SCOPE_RESULT_CACHE_ENTRIES) {
    const oldest = fileScopePathsByWatermark.keys().next().value;
    if (oldest === undefined) break;
    fileScopePathsByWatermark.delete(oldest);
  }
}

function formatRevertWatermark(revert: SessionInfo["revert"]): string {
  if (!revert?.targetMessageID) return "";
  return [
    revert.targetMessageID,
    revert.branchCutAfterMessageID ?? "",
    revert.createdMessageID ?? "",
    revert.branchGeneration ?? 0,
    revert.keptMessageIDs?.length ?? 0,
  ].join(":");
}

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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

interface LightweightCheckpoint {
  checkpointId: string;
  targetMessageId: string;
  snapshotRef: string;
}

function extractLightweightCheckpoint(payload: unknown): LightweightCheckpoint | null {
  const record = asRecord(payload);
  if (!record) return null;
  const scope = record.scope;
  if (scope !== RewindScope.Workspace && scope !== RewindScope.Both) return null;
  const checkpointId = record.checkpointId;
  const snapshotRef = record.snapshotRef;
  const targetMessageId = record.targetMessageId ?? record.messageId;
  if (
    typeof checkpointId !== "string" ||
    checkpointId.length === 0 ||
    typeof snapshotRef !== "string" ||
    snapshotRef.length === 0 ||
    typeof targetMessageId !== "string" ||
    targetMessageId.length === 0
  ) {
    return null;
  }
  return { checkpointId, targetMessageId, snapshotRef };
}

function collectFileSummaryRewindTargets(
  payload: unknown,
  revertedMessageIds: Set<string>,
  revertedCheckpointIds: Set<string>,
): void {
  const record = asRecord(payload);
  if (!record) return;
  if (record.scope !== RewindScope.Workspace || record.reason !== "file_summary_rewind") return;
  if (typeof record.targetMessageId === "string" && record.targetMessageId.length > 0) {
    revertedMessageIds.add(record.targetMessageId);
  }
  if (typeof record.targetCheckpointId === "string" && record.targetCheckpointId.length > 0) {
    revertedCheckpointIds.add(record.targetCheckpointId);
  }
}

function entryPayload(entry: SessionEntryInfo): unknown {
  return asRecord(entry.data)?.payload;
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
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
  const startedAt = performance.now();
  const { context, store, parentSession, fileScopeSessionIds } = options;
  const uniqueSessionIds = [...new Set(fileScopeSessionIds)];
  const scopeEntries = await Promise.all(
    uniqueSessionIds.map(async (sessionId) => {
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
      const watermark = [
        sessionId,
        session?.time.updated ?? 0,
        formatRevertWatermark(session?.revert),
        checkpointEntries.length,
        checkpointEntries.at(-1)?.id ?? "",
        rewindEntries.length,
        rewindEntries.at(-1)?.id ?? "",
        liveEvents.length,
        liveEvents.at(-1)?.id ?? "",
      ].join("|");
      return { sessionId, sid, session, checkpointEntries, rewindEntries, liveEvents, watermark };
    }),
  );

  const scopeCacheKey = scopeEntries.map((entry) => entry.watermark).join(";");
  const cachedScopeResult = readCachedScopeResult(scopeCacheKey);
  if (cachedScopeResult) {
    context.logger?.info("LCode Protocol session file scope paths resolved", {
      cacheHit: true,
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
      event: "lcode_protocol.session.file_scope_paths",
      module: "bootstrap.lcode_protocol",
      pathCount: cachedScopeResult.length,
      sessionCount: scopeEntries.length,
      sessionId: parentSession.id,
    });
    return [...cachedScopeResult];
  }

  const collectedPaths = new Set<string>();
  const pendingReads = new Map<string, PendingSnapshotRead>();
  let totalCheckpointCount = 0;
  let revertBranchCount = 0;

  for (const {
    sessionId,
    sid,
    session,
    checkpointEntries,
    rewindEntries,
    liveEvents,
  } of scopeEntries) {
    if (checkpointEntries.length === 0 && rewindEntries.length === 0 && liveEvents.length === 0) {
      continue;
    }

    const revertedMessageIds = new Set<string>();
    const revertedCheckpointIds = new Set<string>();
    const checkpointsById = new Map<string, LightweightCheckpoint>();

    // 单遍轻量提取并按 checkpointId 去重，避免先 workspaceEventsFromSessionEntries 全量 Zod 校验
    // 再二次 parseCheckpointCreatedPayload 造成千级 checkpoint 重复 CPU 开销。
    for (const event of liveEvents as readonly SessionEvent[]) {
      if (event.type === SessionEventType.RewindTriggered) {
        collectFileSummaryRewindTargets(event.payload, revertedMessageIds, revertedCheckpointIds);
      } else if (event.type === SessionEventType.CheckpointCreated) {
        const checkpoint = extractLightweightCheckpoint(event.payload);
        if (checkpoint && !checkpointsById.has(checkpoint.checkpointId)) {
          checkpointsById.set(checkpoint.checkpointId, checkpoint);
        }
      }
    }
    for (const entry of rewindEntries) {
      collectFileSummaryRewindTargets(
        entryPayload(entry),
        revertedMessageIds,
        revertedCheckpointIds,
      );
    }
    for (const entry of checkpointEntries) {
      const checkpoint = extractLightweightCheckpoint(entryPayload(entry));
      if (checkpoint && !checkpointsById.has(checkpoint.checkpointId)) {
        checkpointsById.set(checkpoint.checkpointId, checkpoint);
      }
    }
    if (checkpointsById.size === 0) continue;
    totalCheckpointCount += checkpointsById.size;

    // 仅当该会话存在 conversation revert 时才裁剪活跃分支；优先读取轻量 messageInfos 避免解码全量 part。
    let activeMessageIds: Set<string> | null = null;
    if (session?.revert?.targetMessageID) {
      revertBranchCount += 1;
      const branchSource = store.messageInfos
        ? (await store.messageInfos({ sessionID: sid })).map((info) => ({ info }))
        : await store.messages({ sessionID: sid });
      const activeBranch = selectActiveConversationBranch(branchSource, {
        branchCutAfterMessageId: session.revert.branchCutAfterMessageID,
        rewindCreatedMessageId: session.revert.createdMessageID,
        rewindKeptMessageIds: session.revert.keptMessageIDs,
        rewindTargetMessageId: session.revert.targetMessageID,
      });
      activeMessageIds = new Set(activeBranch.map((message) => String(message.info.id)));
    }

    for (const checkpoint of checkpointsById.values()) {
      if (
        revertedMessageIds.has(checkpoint.targetMessageId) ||
        revertedCheckpointIds.has(checkpoint.checkpointId)
      ) {
        continue;
      }
      if (activeMessageIds && !activeMessageIds.has(checkpoint.targetMessageId)) continue;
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
    const sorted = [...collectedPaths].sort();
    writeCachedScopeResult(scopeCacheKey, sorted);
    context.logger?.info("LCode Protocol session file scope paths resolved", {
      cacheHit: false,
      checkpointCount: totalCheckpointCount,
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
      event: "lcode_protocol.session.file_scope_paths",
      module: "bootstrap.lcode_protocol",
      pathCount: sorted.length,
      revertBranchCount,
      sessionCount: scopeEntries.length,
      sessionId: parentSession.id,
      uncachedArtifactCount: 0,
    });
    return sorted;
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
  let hadArtifactReadError = false;
  // 按小批次并发读取并在批次间让出事件循环，防止后台扫描阻塞用户并发触发的上滚 rowsRange RPC。
  for (let offset = 0; offset < queue.length; offset += MAX_PARALLEL_SCOPE_ARTIFACT_READS) {
    if (offset > 0) await yieldEventLoop();
    const batch = queue.slice(offset, offset + MAX_PARALLEL_SCOPE_ARTIFACT_READS);
    await Promise.all(
      batch.map(async (item) => {
        try {
          const raw = await readCheckpointRaw(item);
          if (raw === null) {
            unsupportedArtifactRead = true;
            return;
          }
          const paths = extractCheckpointArtifactFilePaths(raw);
          writeCachedCheckpointPaths(item.snapshotRef, paths);
          for (const filePath of paths) collectedPaths.add(filePath);
        } catch (error) {
          hadArtifactReadError = true;
          context.logger?.warn("LCode Protocol session file scope artifact read failed", {
            error: error instanceof Error ? error.message : String(error),
            event: "lcode_protocol.session.file_scope_artifact_read_failed",
            module: "bootstrap.lcode_protocol",
            sessionId: item.sessionId,
            snapshotRef: item.snapshotRef,
          });
        }
      }),
    );
  }

  // 若宿主未提供任何 checkpoint artifact 读取能力，返回 undefined 让客户端平滑回退到旧扫描路径。
  if (unsupportedArtifactRead && collectedPaths.size === 0) return undefined;
  const sorted = [...collectedPaths].sort();
  if (!unsupportedArtifactRead && !hadArtifactReadError) {
    writeCachedScopeResult(scopeCacheKey, sorted);
  }
  context.logger?.info("LCode Protocol session file scope paths resolved", {
    cacheHit: false,
    checkpointCount: totalCheckpointCount,
    durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    event: "lcode_protocol.session.file_scope_paths",
    module: "bootstrap.lcode_protocol",
    pathCount: sorted.length,
    revertBranchCount,
    sessionCount: scopeEntries.length,
    sessionId: parentSession.id,
    uncachedArtifactCount: queue.length,
  });
  return sorted;
}
