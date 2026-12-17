/* 全平台自动更新差量区间合并、大块并行切分与整包分块纯函数调度器（无网络与磁盘 IO）。 */
import { OperationKind } from "electron-updater/out/differentialDownloader/downloadPlanBuilder.js";

/** 默认并发 HTTP Range 连接数：兼顾跨境单流丢包补偿与同源 HTTP/2 / 连接池上限。 */
export const DEFAULT_RANGE_CONCURRENCY = 6;
/** 单次并行 Range 请求的目标分片大小（4 MiB）。 */
export const DEFAULT_RANGE_CHUNK_BYTES = 4 * 1024 * 1024;
/** 启用整包多路并发 Range 下载的最小文件体积阈值（4 MiB；小夹具文件保持单次普通 GET）。 */
export const DEFAULT_MIN_PARALLEL_FULL_BYTES = 4 * 1024 * 1024;
/** 两个差量 DOWNLOAD 区间之间若仅间隔不超过 64 KiB 的旧块 COPY，则合并为单次连续 Range 以消除跨境 RTT。 */
export const DEFAULT_MAX_COALESCE_GAP_BYTES = 64 * 1024;
/** 合并相邻差量区间时的单段最大跨度上限（16 MiB），随后再按 rangeChunkBytes 切分为并行子分片。 */
export const DEFAULT_MAX_COALESCED_SPAN_BYTES = 16 * 1024 * 1024;

export interface RawDifferentialOperation {
  readonly kind: OperationKind;
  readonly start: number;
  readonly end: number;
}

export interface ScheduledCopyTask {
  readonly oldStart: number;
  readonly length: number;
  readonly destOffset: number;
}

export interface ScheduledRangeDownloadTask {
  readonly rangeStart: number;
  readonly rangeEndExclusive: number;
  readonly destOffset: number;
}

export interface OptimizedDifferentialSchedule {
  readonly copyTasks: ScheduledCopyTask[];
  readonly downloadTasks: ScheduledRangeDownloadTask[];
  readonly totalDownloadBytes: number;
  readonly totalOutputBytes: number;
  readonly rawDownloadRangeCount: number;
  readonly coalescedRangeCount: number;
}

export interface DifferentialScheduleOptions {
  readonly maxCoalesceGapBytes?: number;
  readonly maxCoalescedSpanBytes?: number;
  readonly rangeChunkBytes?: number;
}

interface PositionedOperation {
  readonly kind: "copy" | "download";
  readonly srcStart: number;
  readonly length: number;
  readonly destOffset: number;
}

/**
 * 将 electron-updater `computeOperations` 产出的串行差量计划转换为支持随机偏移并发写入的调度表：
 * 1. 计算每项操作在新文件中的精确 `destOffset`；
 * 2. 合并中间仅隔微小 `COPY`（<= 64 KiB）的相邻 `DOWNLOAD`，消除百余次碎小跨境 HTTP 往返；
 * 3. 将超过 `rangeChunkBytes`（默认 4 MiB）的大连续 `DOWNLOAD` 切分为等长并行子区间，让大块变更也能跑满多路并发。
 */
export function buildOptimizedDifferentialSchedule(
  operations: readonly RawDifferentialOperation[],
  options: DifferentialScheduleOptions = {},
): OptimizedDifferentialSchedule {
  const maxCoalesceGapBytes = Math.max(
    0,
    options.maxCoalesceGapBytes ?? DEFAULT_MAX_COALESCE_GAP_BYTES,
  );
  const maxCoalescedSpanBytes = Math.max(
    1,
    options.maxCoalescedSpanBytes ?? DEFAULT_MAX_COALESCED_SPAN_BYTES,
  );
  const rangeChunkBytes = Math.max(1, options.rangeChunkBytes ?? DEFAULT_RANGE_CHUNK_BYTES);

  const positioned: PositionedOperation[] = [];
  let cursor = 0;
  let rawDownloadRangeCount = 0;

  for (const op of operations) {
    const length = op.end - op.start;
    if (!Number.isSafeInteger(length) || length <= 0) {
      throw new Error(`Invalid differential operation bounds: [${op.start}, ${op.end})`);
    }
    if (op.kind === OperationKind.DOWNLOAD) {
      if (op.start !== cursor) {
        throw new Error(
          `Differential DOWNLOAD offset ${op.start} mismatches output cursor ${cursor}`,
        );
      }
      rawDownloadRangeCount += 1;
      positioned.push({
        kind: "download",
        srcStart: op.start,
        length,
        destOffset: cursor,
      });
    } else {
      positioned.push({
        kind: "copy",
        srcStart: op.start,
        length,
        destOffset: cursor,
      });
    }
    cursor += length;
  }

  const copyTasks: ScheduledCopyTask[] = [];
  const mergedDownloads: Array<{ start: number; endExclusive: number }> = [];

  for (let index = 0; index < positioned.length; index += 1) {
    const current = positioned[index]!;
    if (current.kind === "copy") {
      copyTasks.push({
        oldStart: current.srcStart,
        length: current.length,
        destOffset: current.destOffset,
      });
      continue;
    }

    const rangeStart = current.destOffset;
    let rangeEnd = current.destOffset + current.length;

    while (index + 1 < positioned.length) {
      let lookahead = index + 1;
      let gapBytes = 0;
      while (lookahead < positioned.length && positioned[lookahead]!.kind === "copy") {
        gapBytes += positioned[lookahead]!.length;
        lookahead += 1;
      }
      if (lookahead >= positioned.length || positioned[lookahead]!.kind !== "download") {
        break;
      }
      const nextDownload = positioned[lookahead]!;
      const candidateEnd = nextDownload.destOffset + nextDownload.length;
      if (gapBytes > maxCoalesceGapBytes || candidateEnd - rangeStart > maxCoalescedSpanBytes) {
        break;
      }
      rangeEnd = candidateEnd;
      index = lookahead;
    }

    mergedDownloads.push({ start: rangeStart, endExclusive: rangeEnd });
  }

  const downloadTasks: ScheduledRangeDownloadTask[] = [];
  let totalDownloadBytes = 0;

  for (const merged of mergedDownloads) {
    totalDownloadBytes += merged.endExclusive - merged.start;
    for (let offset = merged.start; offset < merged.endExclusive; offset += rangeChunkBytes) {
      const segEnd = Math.min(offset + rangeChunkBytes, merged.endExclusive);
      downloadTasks.push({
        rangeStart: offset,
        rangeEndExclusive: segEnd,
        destOffset: offset,
      });
    }
  }

  return {
    copyTasks,
    downloadTasks,
    totalDownloadBytes,
    totalOutputBytes: cursor,
    rawDownloadRangeCount,
    coalescedRangeCount: mergedDownloads.length,
  };
}

export interface FullDownloadChunk {
  readonly index: number;
  readonly start: number;
  readonly endExclusive: number;
}

export function buildFullDownloadChunks(
  totalBytes: number,
  chunkBytes: number = DEFAULT_RANGE_CHUNK_BYTES,
): FullDownloadChunk[] {
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0) {
    throw new Error(`Invalid full download totalBytes: ${totalBytes}`);
  }
  const step = Math.max(1, chunkBytes);
  const chunks: FullDownloadChunk[] = [];
  let index = 0;
  for (let start = 0; start < totalBytes; start += step) {
    chunks.push({
      index,
      start,
      endExclusive: Math.min(start + step, totalBytes),
    });
    index += 1;
  }
  return chunks;
}
