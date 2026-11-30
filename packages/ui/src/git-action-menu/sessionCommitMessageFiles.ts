import type {
  V4ConversationFileChangesParams,
  V4ConversationFileChangesResult,
  V4ConversationRowsRangeParams,
  V4ConversationRowsRangeResult,
} from "@lcode/shared/lcode-protocol-v4";

export interface SessionCommitFileReader {
  rowsRange(params: V4ConversationRowsRangeParams): Promise<V4ConversationRowsRangeResult>;
  fileChanges(params: V4ConversationFileChangesParams): Promise<V4ConversationFileChangesResult>;
}

const MAX_TERMINAL_TURN_FILE_PATHS_CACHE_ENTRIES = 500;
const MAX_SESSION_COMMIT_FILE_SCOPE_CACHE_ENTRIES = 64;

export interface SessionCommitFileScopeCacheKeyInput {
  scopeKey: string;
  sessionId: string;
  originWorkspaceKey: string;
  remoteSessionId?: string | null;
  refreshKey: string;
  candidatePathsKey: string;
}

/**
 * 构造会话级历史文件范围缓存键。包含 scopeKey（含 logEpoch）、refreshKey（含
 * fileChangesRevision / subagents / workflowRuns / 手动刷新版本）与候选路径键，
 * 确保任意历史变更、回退或跨工作区切换自动失效，不复用过期范围。
 */
export function buildSessionCommitFileScopeCacheKey(
  input: SessionCommitFileScopeCacheKeyInput,
): string {
  return JSON.stringify([
    input.scopeKey,
    input.sessionId,
    input.originWorkspaceKey,
    input.remoteSessionId ?? null,
    input.refreshKey,
    input.candidatePathsKey,
  ]);
}

export function readCachedSessionCommitFileScope(
  cache: Map<string, readonly string[]>,
  key: string,
): readonly string[] | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

export function writeCachedSessionCommitFileScope(
  cache: Map<string, readonly string[]>,
  key: string,
  paths: readonly string[],
  maxEntries = MAX_SESSION_COMMIT_FILE_SCOPE_CACHE_ENTRIES,
): void {
  cache.delete(key);
  cache.set(key, paths);
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/**
 * 为已进入终态的 turn 构造文件路径缓存键；包含 logEpoch 与 fileChanges 状态，
 * 确保 rewind（active -> reverted）或历史重建后立即隔离，不复用过期结果。
 */
function buildTerminalTurnFilePathsCacheKey(
  sessionId: string,
  logEpoch: string,
  rowId: number,
  entityId: string,
  fileChangesState: string | undefined,
): string {
  return `${sessionId}\0${logEpoch}\0${rowId}\0${entityId}\0${fileChangesState ?? "active"}`;
}

function readCachedTurnPaths(
  cache: Map<string, readonly string[]>,
  key: string,
): readonly string[] | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function writeCachedTurnPaths(
  cache: Map<string, readonly string[]>,
  key: string,
  paths: readonly string[],
): void {
  cache.set(key, paths);
  while (cache.size > MAX_TERMINAL_TURN_FILE_PATHS_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** 读取有效分支的历史，不从 AI 文案猜路径；会话谱系只来自宿主持久化目录。 */
export async function collectSessionCommitFilePaths(
  reader: SessionCommitFileReader,
  sessionIds: readonly string[],
  isCurrent: () => boolean,
  turnFilePathsCache?: Map<string, readonly string[]>,
): Promise<string[]> {
  const paths = new Set<string>();
  const queue = [...new Set(sessionIds)];
  await Promise.all(
    Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length && isCurrent()) {
        const sessionId = queue.shift()!;
        let beforeRowId: number | undefined;
        let logEpoch: string | undefined;
        while (isCurrent()) {
          const page = await reader.rowsRange({ sessionId, limit: 200, beforeRowId });
          if (!isCurrent()) break;
          if (logEpoch !== undefined && logEpoch !== page.atLogEpoch)
            throw new Error("commit_file_scope_changed");
          logEpoch = page.atLogEpoch;
          for (const row of page.rows) {
            if (!isCurrent()) break;
            if (
              row.kind !== "turnHeader" ||
              !row.entityId ||
              !row.fileChanges?.files ||
              row.fileChanges.state === "reverted"
            )
              continue;
            const isTerminalTurn = row.state !== "running";
            const cacheKey =
              turnFilePathsCache && isTerminalTurn
                ? buildTerminalTurnFilePathsCacheKey(
                    sessionId,
                    page.atLogEpoch,
                    row.rowId,
                    row.entityId,
                    row.fileChanges.state,
                  )
                : null;
            const cachedPaths =
              cacheKey && turnFilePathsCache
                ? readCachedTurnPaths(turnFilePathsCache, cacheKey)
                : undefined;
            if (cachedPaths) {
              for (const path of cachedPaths) paths.add(path);
              continue;
            }
            const changes = await reader.fileChanges({
              sessionId,
              target: { rowId: row.rowId, entityId: row.entityId },
              baseRevision: page.atRevision,
              baseLogEpoch: page.atLogEpoch,
            });
            if (!isCurrent()) break;
            const resolvedPaths =
              changes.state === "reverted" ? [] : changes.items.map((item) => item.path);
            if (cacheKey && turnFilePathsCache) {
              writeCachedTurnPaths(turnFilePathsCache, cacheKey, resolvedPaths);
            }
            for (const path of resolvedPaths) paths.add(path);
          }
          if (!page.hasMore) break;
          const next = page.rows[0]?.rowId;
          if (next === undefined || (beforeRowId !== undefined && next >= beforeRowId))
            throw new Error("commit_file_scope_cursor_invalid");
          beforeRowId = next;
        }
      }
    }),
  );
  return isCurrent() ? [...paths].sort() : [];
}
