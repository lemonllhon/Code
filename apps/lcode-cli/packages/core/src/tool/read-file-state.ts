// ============================================================
// Read File State Helpers
// ============================================================

import { createHash } from "node:crypto";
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

export function workspaceReadState(
  states: Map<string, ReadFileStateMap>,
  key: string,
): ReadFileStateMap {
  let state = states.get(key);
  if (!state) states.set(key, (state = new Map()));
  return state;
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

export function computeNormalizedContentSha256(content: string): string {
  return createHash("sha256").update(normalizeLineEndings(content), "utf8").digest("hex");
}

export function hasReadStateChanged(
  lastRead: ReadFileStateEntry,
  currentRead: FileSystemReadTextResult,
  editTarget?: string,
): boolean {
  if ((lastRead.offset ?? 1) <= 1 && lastRead.limit === undefined) {
    if (lastRead.normalizedContentSha256 && lastRead.content.length === 0) {
      return computeNormalizedContentSha256(currentRead.content) !== lastRead.normalizedContentSha256;
    }
    return normalizeLineEndings(lastRead.content) !== normalizeLineEndings(currentRead.content);
  }
  // 大小、时间戳不能证明等长内容未变。全量替换必须有可比较的版本；
  // 单处 Edit 可以直接用本次已读取的正文核实原先观察的范围。
  const currentRevision = currentRead.revision;
  if (lastRead.revisionId && currentRevision?.id)
    return (
      lastRead.revisionId !== currentRevision.id ||
      (lastRead.sizeBytes !== undefined && lastRead.sizeBytes !== currentRead.sizeBytes) ||
      (lastRead.mtimeMs !== undefined &&
        currentRevision.mtimeMs !== undefined &&
        normalizeReadFileStateMtimeMs(lastRead.mtimeMs) !==
          normalizeReadFileStateMtimeMs(currentRevision.mtimeMs))
    );
  if (
    !editTarget ||
    !normalizeLineEndings(lastRead.content).includes(normalizeLineEndings(editTarget))
  )
    return true;
  const start = Math.max(0, (lastRead.offset ?? 1) - 1);
  const observed = normalizeLineEndings(lastRead.content);
  const lines = normalizeLineEndings(currentRead.content).split("\n");
  return lines.slice(start, start + observed.split("\n").length).join("\n") !== observed;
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

/**
 * 仅解除 Read 的 file_unchanged 去重而不作废同版本文件的可编辑授权。
 * 用于 old_string_not_found / ambiguous_old_string：文件磁盘版本未变，模型既可直接修正重试，
 * 也可主动 Read 拿到真实正文而非 file_unchanged。
 */
export function markReadFileStateNeedsContentReplay(
  state: ReadFileStateMap | undefined,
  filePath: string,
  platform: ReadFileStatePlatform = currentPlatform,
): number {
  if (!state) return 0;
  const pathKey = createReadFileStatePathKey(filePath, platform);
  let updated = 0;
  for (const [key, entry] of state) {
    if (createReadFileStatePathKey(entry.path, platform) !== pathKey) continue;
    state.set(key, { ...entry, needsContentReplay: true });
    updated++;
  }
  return updated;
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
