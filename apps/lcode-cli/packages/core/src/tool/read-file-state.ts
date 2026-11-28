// ============================================================
// Read File State Helpers
// ============================================================

import { platform as currentPlatform } from "node:process";
import type { FileSystemReadTextResult } from "@lcode/contracts";
import { normalizeLineEndings } from "./edit-matchers.js";
import { normalizeToolPathForComparison } from "./path-normalization.js";
import type { ReadFileStateEntry, ReadFileStateMap } from "./types.js";

type ReadFileStatePlatform = NodeJS.Platform;

export const READ_FILE_UNCHANGED_STUB =
  "Wasted call — file unchanged since your last Read. Refer to that earlier tool_result instead.";

function createReadFileStatePathKey(
  filePath: string,
  platform: ReadFileStatePlatform = currentPlatform,
): string {
  return normalizeToolPathForComparison(filePath, platform);
}

export function addReadLineNumbers({
  content,
  startLine,
}: {
  content: string;
  startLine: number;
}): string {
  return content
    .split(/\r?\n/u)
    .map((line, index) => `${index + startLine}\t${line}`)
    .join("\n");
}

export function createReadFileStateKey(
  filePath: string,
  offset: number | undefined,
  limit: number | undefined,
  platform: ReadFileStatePlatform = currentPlatform,
): string {
  return [
    createReadFileStatePathKey(filePath, platform),
    String(offset ?? 1),
    limit === undefined ? "" : String(limit),
  ].join("\0");
}

export function findEditableReadFileState(
  readFileState: ReadFileStateMap | undefined,
  filePath: string,
  platform: ReadFileStatePlatform = currentPlatform,
): ReadFileStateEntry | undefined {
  return findLatestReadFileState(readFileState, filePath, platform);
}

export function findLatestReadFileState(
  readFileState: ReadFileStateMap | undefined,
  filePath: string,
  platform: ReadFileStatePlatform = currentPlatform,
): ReadFileStateEntry | undefined {
  if (!readFileState) return undefined;

  // 优先返回 full Read 会让 Bash/formatter 改完文件后即使模型按提示重新
  // range Read，Edit/Write 仍拿旧 full Read 做 mtime 校验并持续误报 stale。这里按
  // 单文件最新 read-state 语义选择基准；真正的 partial view 由消费者单独拒绝。
  return findLatestReadFileStateByPath(readFileState, filePath, platform, () => true);
}

export function prepareReadFileStateForCompactedContext(state: ReadFileStateMap): void {
  const latest = new Map<string, [string, ReadFileStateEntry]>();
  for (const [key, entry] of state) {
    const pathKey = createReadFileStatePathKey(entry.path);
    const previous = latest.get(pathKey)?.[1];
    if (previous && entry.readAt.getTime() < previous.readAt.getTime()) continue;
    latest.set(pathKey, [key, entry]);
  }
  // 压缩只替换模型上下文。保留每个文件的最新版本证据，避免 Edit 误报未读；
  // 主动重读仍须返回正文，因为原 Read 的结果可能已被压缩掉。
  state.clear();
  for (const [key, entry] of latest.values()) {
    state.set(key, { ...entry, needsContentReplay: true });
  }
}

export function normalizeReadFileStateMtimeMs(mtimeMs: number | undefined): number | undefined {
  if (mtimeMs === undefined) return undefined;
  return Math.floor(mtimeMs);
}

export function hasReadStateChanged(
  lastRead: ReadFileStateEntry,
  currentRead: FileSystemReadTextResult,
): boolean {
  if ((lastRead.offset ?? 1) <= 1 && lastRead.limit === undefined) {
    return normalizeLineEndings(lastRead.content) !== normalizeLineEndings(currentRead.content);
  }
  const currentRevision = currentRead.revision;
  // 范围正文无法证明整份文件仍一致。已知版本冲突优先于 mtime/size。
  if (lastRead.revisionId && currentRevision?.id && lastRead.revisionId !== currentRevision.id)
    return true;
  const previousMtime = normalizeReadFileStateMtimeMs(lastRead.mtimeMs);
  const currentMtime = normalizeReadFileStateMtimeMs(currentRevision?.mtimeMs);
  if (previousMtime !== undefined && currentMtime !== undefined)
    return currentMtime > previousMtime || lastRead.sizeBytes !== currentRead.sizeBytes;
  return lastRead.sizeBytes !== undefined && lastRead.sizeBytes !== currentRead.sizeBytes;
}

export function invalidateReadFileState(
  state: ReadFileStateMap | undefined,
  filePath: string,
  platform: ReadFileStatePlatform = currentPlatform,
): number {
  if (!state) return 0;
  const pathKey = createReadFileStatePathKey(filePath, platform);
  let removed = 0;
  for (const [key, entry] of state) {
    if (createReadFileStatePathKey(entry.path, platform) !== pathKey) continue;
    state.delete(key);
    removed++;
  }
  return removed;
}

function findLatestReadFileStateByPath(
  readFileState: ReadFileStateMap,
  filePath: string,
  platform: ReadFileStatePlatform,
  accepts: (entry: ReadFileStateEntry) => boolean,
): ReadFileStateEntry | undefined {
  const pathKey = createReadFileStatePathKey(filePath, platform);
  let latest: ReadFileStateEntry | undefined;
  let latestReadAt = Number.NEGATIVE_INFINITY;
  for (const entry of readFileState.values()) {
    if (createReadFileStatePathKey(entry.path, platform) !== pathKey) continue;
    if (!accepts(entry)) continue;
    const readAt = entry.readAt.getTime();
    if (readAt < latestReadAt) continue;
    latest = entry;
    latestReadAt = readAt;
  }
  return latest;
}
