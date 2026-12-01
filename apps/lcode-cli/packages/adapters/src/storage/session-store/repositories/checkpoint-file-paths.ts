import type { DatabaseSync } from "node:sqlite";

const READ_CHUNK_SIZE = 500;

export interface CheckpointFilePathsEntry {
  readonly snapshotRef: string;
  readonly paths: readonly string[];
}

interface CheckpointFilePathsRow {
  snapshot_ref: string;
  paths_json: string;
}

/**
 * 批量读取不可变 checkpoint artifact 的相对路径持久化缓存。
 * 损坏或格式异常的 `paths_json` 行会被静默忽略（按未命中处理），由调用方回源重读并覆盖修复。
 */
export function readCheckpointFilePaths(
  db: DatabaseSync,
  snapshotRefs: readonly string[],
): Map<string, readonly string[]> {
  const uniqueRefs: string[] = [];
  const seen = new Set<string>();
  for (const ref of snapshotRefs) {
    if (!ref || seen.has(ref)) continue;
    seen.add(ref);
    uniqueRefs.push(ref);
  }
  const result = new Map<string, readonly string[]>();
  if (uniqueRefs.length === 0) return result;

  const statement = db.prepare(
    "select snapshot_ref, paths_json from checkpoint_file_paths where snapshot_ref in (select value from json_each(?))",
  );
  for (let offset = 0; offset < uniqueRefs.length; offset += READ_CHUNK_SIZE) {
    const chunk = uniqueRefs.slice(offset, offset + READ_CHUNK_SIZE);
    const rows = statement.all(JSON.stringify(chunk)) as unknown as CheckpointFilePathsRow[];
    for (const row of rows) {
      const parsed = decodePathsJson(row.paths_json);
      if (parsed) {
        result.set(row.snapshot_ref, parsed);
      }
    }
  }
  return result;
}

/**
 * 单事务批量 upsert 不可变 checkpoint artifact 的相对路径缓存。
 * 使用 savepoint 兼容独立调用与外层已开启事务的场景。
 */
export function writeCheckpointFilePaths(
  db: DatabaseSync,
  entries: readonly CheckpointFilePathsEntry[],
): void {
  const validEntries = entries.filter((entry) => entry.snapshotRef.length > 0);
  if (validEntries.length === 0) return;

  const statement = db.prepare(
    "insert or replace into checkpoint_file_paths (snapshot_ref, paths_json) values (?, ?)",
  );
  db.exec("savepoint checkpoint_file_paths_write");
  try {
    for (const entry of validEntries) {
      statement.run(entry.snapshotRef, JSON.stringify(entry.paths));
    }
    db.exec("release savepoint checkpoint_file_paths_write");
  } catch (error) {
    db.exec(
      "rollback to savepoint checkpoint_file_paths_write; release savepoint checkpoint_file_paths_write",
    );
    throw error;
  }
}

function decodePathsJson(raw: string): readonly string[] | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    for (const item of parsed) {
      if (typeof item !== "string" || item.length === 0) return undefined;
    }
    return parsed as readonly string[];
  } catch {
    return undefined;
  }
}
