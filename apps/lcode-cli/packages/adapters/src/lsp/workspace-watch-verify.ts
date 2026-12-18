import { stat } from "node:fs/promises";
import { basename } from "node:path";
import type { InstalledLspServer } from "./server.js";
import { normalizeWatchPath } from "./workspace-watch-paths.js";

/**
 * Windows NTFS `DisableLastAccess=2`（Win10/11 默认）会在读取距上次访问超过 1 小时的旧文件/目录时更新 atime，
 * 导致 libuv `ReadDirectoryChangesW` 对纯只读操作发射 `change` 事件；仅在 mtime 与 ctime 均早于监视器挂载基线
 * 超过此安全时钟容差（或与上次观测元数据完全一致）时判定为纯 atime 噪声并丢弃。
 */
export const WATCH_ATIME_SKEW_MS = 2_500;
export const SELF_NOTIFY_ECHO_MS = 300;
const SELF_NOTIFY_MAX_ECHOES = 2;
const MAX_OBSERVED_META_ENTRIES = 2_048;
const LCODE_ATOMIC_TEMP_PATTERN = /^.+\.tmp\.\d+\.[0-9a-f]{12}$/iu;

export function collectWatchedExtensions(server: InstalledLspServer): Set<string> {
  const exts = new Set<string>();
  for (const ext of Object.keys(server.extensions)) exts.add(ext.toLowerCase());
  if (server.inferredExtensions) {
    for (const ext of Object.keys(server.inferredExtensions)) exts.add(ext.toLowerCase());
  }
  if (server.watchedExtensions) {
    for (const ext of server.watchedExtensions) exts.add(ext.toLowerCase());
  }
  return exts;
}

export class SelfNotifyEchoFilter {
  private readonly entries = new Map<string, { at: number; remaining: number }>();

  mark(absPath: string): void {
    const now = performance.now();
    if (this.entries.size >= 64) {
      for (const [key, entry] of this.entries) {
        if (now - entry.at > SELF_NOTIFY_ECHO_MS) this.entries.delete(key);
      }
    }
    this.entries.set(normalizeWatchPath(absPath), { at: now, remaining: SELF_NOTIFY_MAX_ECHOES });
  }

  consume(absPath: string, windowMs: number = SELF_NOTIFY_ECHO_MS): boolean {
    const key = normalizeWatchPath(absPath);
    const entry = this.entries.get(key);
    if (!entry) return false;
    if (performance.now() - entry.at > windowMs || entry.remaining <= 0) {
      this.entries.delete(key);
      return false;
    }
    if (--entry.remaining <= 0) this.entries.delete(key);
    return true;
  }

  clear(): void {
    this.entries.clear();
  }
}

export interface WatchedChangeMeta {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  isDir: boolean;
}

/** 识别 LCode 原子写盘产生的临时中转文件（`<name>.tmp.<pid>.<12-hex>`），避免大仓目录快照截断时触发误重启。 */
export function isLcodeAtomicTempPath(relPath: string): boolean {
  const leaf = basename(relPath);
  return LCODE_ATOMIC_TEMP_PATTERN.test(leaf);
}

/**
 * 纯函数判定：当文件/目录的 mtime、ctime、size 与目录属性均未发生变化，或首次观测时 mtime 与 ctime
 * 均严格早于监视器挂载基线减去时钟容差，则说明该 `change` 仅由只读访问更新 NTFS `atime` 引发。
 */
export function isAtimeOnlyWatchChange(
  meta: WatchedChangeMeta,
  previous: WatchedChangeMeta | undefined,
  watchStartedAtMs: number,
  skewMs: number = WATCH_ATIME_SKEW_MS,
): boolean {
  if (
    previous &&
    previous.mtimeMs === meta.mtimeMs &&
    previous.ctimeMs === meta.ctimeMs &&
    previous.size === meta.size &&
    previous.isDir === meta.isDir
  ) {
    return true;
  }
  if (!previous && Math.max(meta.mtimeMs, meta.ctimeMs) < watchStartedAtMs - skewMs) {
    return true;
  }
  return false;
}

interface PendingPathVerification {
  promise: Promise<void>;
  latestSeq: number;
  confirm: (eventSeq: number) => void;
  needsRecheck: boolean;
}

/**
 * Windows `fs.watch` `change` 事件异步元数据核验器：
 * - 按规范路径合并高频突发事件，避免同一文件短时多次触发重复 stat；
 * - 若核验在途期间同路径再次收到 `change`，推进最新序号并尾随复核一次，确保不漏掉并发真写入且不回退事件序号；
 * - 提供 `settle(signal)` 屏障供入槽预备、热同步与终态复核等待在途核验落定。
 */
export class WinWatchChangeVerifier {
  private watchStartedAtMs = 0;
  private eventSeq = 0;
  private readonly observedMeta = new Map<string, WatchedChangeMeta>();
  private readonly inFlightByPath = new Map<string, PendingPathVerification>();

  constructor(
    private readonly statPath: (absPath: string) => Promise<WatchedChangeMeta> = async (
      absPath,
    ) => {
      const info = await stat(absPath);
      return {
        mtimeMs: info.mtimeMs,
        ctimeMs: info.ctimeMs,
        size: info.size,
        isDir: info.isDirectory(),
      };
    },
  ) {}

  get currentEventSeq(): number {
    return this.eventSeq;
  }

  reset(startedAtMs: number = Date.now()): void {
    // 保持 eventSeq 在槽位生命周期内单调递增，避免重启监视器后旧 preEntryWatchSeq 与新事件冲突。
    this.watchStartedAtMs = startedAtMs;
    this.observedMeta.clear();
    this.inFlightByPath.clear();
  }

  private rememberMeta(normKey: string, meta: WatchedChangeMeta): void {
    if (this.observedMeta.has(normKey)) {
      this.observedMeta.delete(normKey);
    } else if (this.observedMeta.size >= MAX_OBSERVED_META_ENTRIES) {
      const oldest = this.observedMeta.keys().next().value;
      if (oldest !== undefined) this.observedMeta.delete(oldest);
    }
    this.observedMeta.set(normKey, meta);
  }

  verify(
    absPath: string,
    normKey: string,
    isStillCurrent: () => boolean,
    onConfirmed: (eventSeq: number) => void,
  ): void {
    const seq = ++this.eventSeq;
    const existing = this.inFlightByPath.get(normKey);
    if (existing) {
      existing.latestSeq = seq;
      existing.confirm = onConfirmed;
      existing.needsRecheck = true;
      return;
    }

    const entry: PendingPathVerification = {
      promise: Promise.resolve(),
      latestSeq: seq,
      confirm: onConfirmed,
      needsRecheck: false,
    };
    const runProbe = async (): Promise<void> => {
      if (!isStillCurrent()) return;
      try {
        const meta = await this.statPath(absPath);
        if (!isStillCurrent()) return;
        const previous = this.observedMeta.get(normKey);
        const atimeOnly = isAtimeOnlyWatchChange(meta, previous, this.watchStartedAtMs);
        this.rememberMeta(normKey, meta);
        if (!atimeOnly) entry.confirm(entry.latestSeq);
      } catch (statError) {
        // 核验期间路径已消失或无法读取（如瞬时删除/替换），保守视为真实变更触发失效或同步。
        void statError;
        if (!isStillCurrent()) return;
        this.observedMeta.delete(normKey);
        entry.confirm(entry.latestSeq);
      }
    };

    const runLoop = async (): Promise<void> => {
      try {
        await runProbe();
        while (entry.needsRecheck && isStillCurrent()) {
          entry.needsRecheck = false;
          await runProbe();
        }
      } finally {
        if (this.inFlightByPath.get(normKey) === entry) {
          this.inFlightByPath.delete(normKey);
        }
      }
    };

    entry.promise = runLoop();
    this.inFlightByPath.set(normKey, entry);
  }

  async settle(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (!this.inFlightByPath.size) return;
    let onAbort: (() => void) | undefined;
    const aborted = signal
      ? new Promise<never>((_, reject) => {
          onAbort = () => reject(signal.reason);
          signal.addEventListener("abort", onAbort, { once: true });
        })
      : undefined;
    try {
      while (this.inFlightByPath.size) {
        const batch = Promise.all([...this.inFlightByPath.values()].map((item) => item.promise));
        if (aborted) await Promise.race([batch, aborted]);
        else await batch;
        signal?.throwIfAborted();
      }
    } finally {
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    }
  }
}
