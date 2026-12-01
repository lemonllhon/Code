import type { SessionInfo } from "@lcode/contracts";

const MAX_CHECKPOINT_FILE_PATHS_CACHE_ENTRIES = 8_000;
const MAX_SCOPE_RESULT_CACHE_ENTRIES = 128;

/**
 * 进程级不可变 checkpoint artifact 路径缓存（Tier 1 内存 LRU：snapshotRef -> 去重路径列表）。
 *
 * 根因：长会话包含数百至上千个大体积 checkpoint JSON（60MB+），重复扫描会造成磁盘与 JSON 解析瓶颈。
 * 修复依据：不可变 snapshotRef 在内存 LRU 命中时零 IO 返回；跨进程重启后由 Tier 2 SQLite
 * `checkpoint_file_paths` 表回填，避免再次读取磁盘 artifact。
 */
const checkpointFilePathsByRef = new Map<string, readonly string[]>();

/**
 * 进程级按严格会话水位建键的 fileScopePaths 有界 LRU 缓存。
 * 缓存键包含谱系每个会话的更新时间、revert 锚点、checkpoint/rewind 数量与尾项 ID 及
 * 实时事件数与尾项 ID，任一变化立即失效，且跳过任何 artifact 读取失败的结果。
 */
const fileScopePathsByWatermark = new Map<string, readonly string[]>();

export function readCachedScopeResult(key: string): readonly string[] | undefined {
  const hit = fileScopePathsByWatermark.get(key);
  if (!hit) return undefined;
  fileScopePathsByWatermark.delete(key);
  fileScopePathsByWatermark.set(key, hit);
  return hit;
}

export function writeCachedScopeResult(key: string, paths: readonly string[]): void {
  fileScopePathsByWatermark.delete(key);
  fileScopePathsByWatermark.set(key, paths);
  while (fileScopePathsByWatermark.size > MAX_SCOPE_RESULT_CACHE_ENTRIES) {
    const oldest = fileScopePathsByWatermark.keys().next().value;
    if (oldest === undefined) break;
    fileScopePathsByWatermark.delete(oldest);
  }
}

export function formatRevertWatermark(revert: SessionInfo["revert"]): string {
  if (!revert?.targetMessageID) return "";
  return [
    revert.targetMessageID,
    revert.branchCutAfterMessageID ?? "",
    revert.createdMessageID ?? "",
    revert.branchGeneration ?? 0,
    revert.keptMessageIDs?.length ?? 0,
  ].join(":");
}

export function readCachedCheckpointPaths(snapshotRef: string): readonly string[] | undefined {
  const hit = checkpointFilePathsByRef.get(snapshotRef);
  if (!hit) return undefined;
  checkpointFilePathsByRef.delete(snapshotRef);
  checkpointFilePathsByRef.set(snapshotRef, hit);
  return hit;
}

export function writeCachedCheckpointPaths(snapshotRef: string, paths: readonly string[]): void {
  checkpointFilePathsByRef.delete(snapshotRef);
  checkpointFilePathsByRef.set(snapshotRef, paths);
  while (checkpointFilePathsByRef.size > MAX_CHECKPOINT_FILE_PATHS_CACHE_ENTRIES) {
    const oldest = checkpointFilePathsByRef.keys().next().value;
    if (oldest === undefined) break;
    checkpointFilePathsByRef.delete(oldest);
  }
}

/** 仅供测试清理进程内缓存（模拟 CLI 重启后的跨进程冷读）。 */
export function resetSessionFileScopeCachesForTest(): void {
  checkpointFilePathsByRef.clear();
  fileScopePathsByWatermark.clear();
}
