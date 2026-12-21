import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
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
const MAX_VERSION_HASH_BYTES = 4_000_000;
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

export interface WatchedChangeMeta {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  isDir: boolean;
}

export interface WatchedFileVersion extends WatchedChangeMeta {
  readonly exists: boolean;
  /** false 表示无法确认是否存在或无法读取正文，版本未知；绝不能与另一次失败判为同一版本。 */
  readonly readable?: boolean;
  readonly hash?: string;
}

export async function captureWatchedFileVersion(absPath: string): Promise<WatchedFileVersion> {
  try {
    const info = await stat(absPath);
    const isDir = info.isDirectory();
    const base = {
      mtimeMs: info.mtimeMs,
      ctimeMs: info.ctimeMs,
      size: info.size,
      isDir,
    };
    if (isDir || info.size > MAX_VERSION_HASH_BYTES) {
      return { exists: true, readable: true, ...base };
    }
    try {
      const content = await readFile(absPath);
      const hash = createHash("sha256").update(content).digest("hex");
      return { exists: true, readable: true, ...base, hash };
    } catch {
      // Windows 排他写锁会让 stat 成功而 read 失败（EBUSY）：文件仍存在，只是版本未知。
      return { exists: true, readable: false, ...base };
    }
  } catch (error) {
    // ENOENT/ENOTDIR 可以确认删除。同一删除的回声若误判为外部修改，会让刚复用的连接重启。
    const code = (error as NodeJS.ErrnoException).code;
    const missing = code === "ENOENT" || code === "ENOTDIR";
    return { exists: false, readable: missing, isDir: false, mtimeMs: 0, ctimeMs: 0, size: 0 };
  }
}

export function isSameWatchedFileVersion(a: WatchedFileVersion, b: WatchedFileVersion): boolean {
  if (a.readable === false || b.readable === false) return false;
  return (
    a.exists === b.exists &&
    a.isDir === b.isDir &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs &&
    a.hash === b.hash
  );
}

interface SelfNotifyEntry {
  at: number;
  remaining: number;
  version: Promise<WatchedFileVersion | undefined>;
}

export type EchoVerifyResult =
  | { status: "no_entry" }
  | { status: "suppressed"; meta?: WatchedChangeMeta }
  | { status: "changed"; meta?: WatchedChangeMeta };

/**
 * 根因：此前仅按路径和 300 ms 窗口抑制自通知回声，在 Windows 上紧随保存后的外部修改（如 11 ms 后 `tag-b` → `tag-c`）
 * 会在核对磁盘版本前被误吞，导致热查询漏掉新引用。
 * 修复依据：登记自通知时立即异步采集磁盘版本（元数据 + 有界内容摘要），事件到达时核对当前磁盘版本；
 * 仅当确认仍属同一版本才抑制回声，一旦磁盘版本变化立即放行真实外部修改。
 */
export class SelfNotifyEchoFilter {
  private readonly entries = new Map<string, SelfNotifyEntry>();
  private readonly pendingMarks = new Set<Promise<void>>();

  constructor(
    private readonly captureVersion: (
      absPath: string,
    ) => Promise<WatchedFileVersion> = captureWatchedFileVersion,
  ) {}

  mark(absPath: string): void {
    const now = performance.now();
    if (this.entries.size >= 64) {
      for (const [key, entry] of this.entries) {
        if (now - entry.at > SELF_NOTIFY_ECHO_MS) this.entries.delete(key);
      }
    }
    const version = this.captureVersion(absPath).catch(() => undefined);
    const tracker = version.then(
      () => undefined,
      () => undefined,
    );
    this.pendingMarks.add(tracker);
    void tracker.finally(() => this.pendingMarks.delete(tracker));
    this.entries.set(normalizeWatchPath(absPath), {
      at: now,
      remaining: SELF_NOTIFY_MAX_ECHOES,
      version,
    });
  }

  hasPending(absPath: string, windowMs: number = SELF_NOTIFY_ECHO_MS): boolean {
    const key = normalizeWatchPath(absPath);
    const entry = this.entries.get(key);
    if (!entry) return false;
    if (performance.now() - entry.at > windowMs || entry.remaining <= 0) {
      this.entries.delete(key);
      return false;
    }
    return true;
  }

  async settleMarks(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (!this.pendingMarks.size) return;
    let onAbort: (() => void) | undefined;
    const aborted = signal
      ? new Promise<never>((_, reject) => {
          onAbort = () => reject(signal.reason);
          signal.addEventListener("abort", onAbort, { once: true });
        })
      : undefined;
    try {
      while (this.pendingMarks.size) {
        const batch = Promise.all(this.pendingMarks);
        if (aborted) await Promise.race([batch, aborted]);
        else await batch;
        signal?.throwIfAborted();
      }
    } finally {
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  async verifyAndConsume(
    absPath: string,
    windowMs: number = SELF_NOTIFY_ECHO_MS,
  ): Promise<EchoVerifyResult> {
    const key = normalizeWatchPath(absPath);
    const entry = this.entries.get(key);
    if (!entry) return { status: "no_entry" };
    if (performance.now() - entry.at > windowMs || entry.remaining <= 0) {
      if (this.entries.get(key) === entry) this.entries.delete(key);
      return { status: "no_entry" };
    }
    const [expected, actual] = await Promise.all([
      entry.version,
      this.captureVersion(absPath).catch(() => undefined),
    ]);
    const meta = actual?.exists
      ? { mtimeMs: actual.mtimeMs, ctimeMs: actual.ctimeMs, size: actual.size, isDir: actual.isDir }
      : undefined;
    if (!expected || !actual || !isSameWatchedFileVersion(expected, actual)) {
      if (this.entries.get(key) === entry) this.entries.delete(key);
      return { status: "changed", meta };
    }
    if (this.entries.get(key) === entry && --entry.remaining <= 0) this.entries.delete(key);
    return { status: "suppressed", meta };
  }

  clear(): void {
    this.entries.clear();
  }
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
  checkAtime: boolean;
  verifyEcho?: () => Promise<EchoVerifyResult>;
  needsRecheck: boolean;
}

/**
 * Windows `fs.watch` 异步元数据与自通知版本核验器：
 * - 按规范路径合并高频突发事件，并在核验在途期间新事件到达时推进最新序号与尾随复核；
 * - 统一承载 Windows NTFS `atime` 过滤与自通知版本回声核验，供 `settle(signal)` 屏障等待落定。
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
    options?: { checkAtime?: boolean; verifyEcho?: () => Promise<EchoVerifyResult> },
  ): void {
    const seq = ++this.eventSeq;
    const checkAtime = options?.checkAtime ?? true;
    const existing = this.inFlightByPath.get(normKey);
    if (existing) {
      existing.latestSeq = seq;
      existing.confirm = onConfirmed;
      existing.checkAtime = checkAtime;
      existing.verifyEcho = options?.verifyEcho;
      existing.needsRecheck = true;
      return;
    }

    const entry: PendingPathVerification = {
      promise: Promise.resolve(),
      latestSeq: seq,
      confirm: onConfirmed,
      checkAtime,
      verifyEcho: options?.verifyEcho,
      needsRecheck: false,
    };
    const runProbe = async (): Promise<void> => {
      if (!isStillCurrent()) return;
      if (entry.verifyEcho) {
        const echo = await entry.verifyEcho();
        if (!isStillCurrent()) return;
        if (echo.status !== "no_entry" && echo.meta) this.rememberMeta(normKey, echo.meta);
        if (echo.status === "suppressed") return;
        if (echo.status === "changed") {
          entry.confirm(entry.latestSeq);
          return;
        }
      }
      if (!entry.checkAtime) {
        entry.confirm(entry.latestSeq);
        return;
      }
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
