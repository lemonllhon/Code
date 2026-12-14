import { watch, type FSWatcher } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { LanguageConnection } from "./connection.js";
import type { InstalledLspServer } from "./server.js";
import {
  collectKnownFiles,
  isIgnoredWatchPath,
  isManifestPath,
  normalizeWatchPath,
  relativeWithinWatchRoot,
  supportsRecursiveWatch,
} from "./workspace-watch-paths.js";

export { isIgnoredWatchPath, isManifestPath, supportsRecursiveWatch };

const MAX_PENDING_CHANGES = 128;
const SELF_NOTIFY_ACTIVE_ECHO_MS = 300;
const SELF_NOTIFY_INVALIDATE_ECHO_MS = 300;
const SELF_NOTIFY_MAX_ECHOES = 2;

function collectWatchedExtensions(server: InstalledLspServer): Set<string> {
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

/**
 * 槽位级工作区变更跟踪器：
 * - 在受支持平台挂载轻量无保活递归 fs.watch，把外部修改同步为 workspace/didChangeWatchedFiles；
 * - 接收 Edit/Write 写入路径通知，普通源码变更走热同步不杀进程，清单/锁文件或并发修改则失效重建；
 * - 对 invalidateOnStructureChange（如 csharp-ls 静态 MSBuild 文件集）跟踪启动期文件列表，新增/删除即重建。
 */
export class SlotFileChangeTracker {
  private watcher?: FSWatcher;
  private readonly watchedExtensions: ReadonlySet<string>;
  private readonly pendingChanges = new Map<string, { absPath: string; seq: number }>();
  private readonly selfNotified = new Map<string, { at: number; remaining: number }>();
  private knownFiles?: Set<string>;
  private structureTrackingExact = false;
  private seq = 0;

  constructor(
    private readonly server: InstalledLspServer,
    private readonly root: string,
    private readonly serverRoot: string,
    private readonly isActive: () => boolean,
    private readonly onInvalidate: () => void,
  ) {
    this.watchedExtensions = collectWatchedExtensions(server);
  }

  private markSelfNotified(absPath: string) {
    const now = performance.now();
    if (this.selfNotified.size >= 64) {
      for (const [key, entry] of this.selfNotified) {
        if (now - entry.at > SELF_NOTIFY_ACTIVE_ECHO_MS) this.selfNotified.delete(key);
      }
    }
    this.selfNotified.set(normalizeWatchPath(absPath), {
      at: now,
      remaining: SELF_NOTIFY_MAX_ECHOES,
    });
  }

  private consumeSelfNotified(absPath: string, windowMs: number): boolean {
    const key = normalizeWatchPath(absPath);
    const entry = this.selfNotified.get(key);
    if (!entry) return false;
    if (performance.now() - entry.at > windowMs || entry.remaining <= 0) {
      this.selfNotified.delete(key);
      return false;
    }
    if (--entry.remaining <= 0) this.selfNotified.delete(key);
    return true;
  }

  private isNewStructureFile(absPath: string): boolean {
    if (!this.server.invalidateOnStructureChange) return false;
    return !this.structureTrackingExact || !this.knownFiles?.has(normalizeWatchPath(absPath));
  }

  private queueChange(absPath: string): boolean {
    const uri = pathToFileURL(resolve(absPath)).href;
    this.pendingChanges.set(uri, { absPath: resolve(absPath), seq: ++this.seq });
    if (this.pendingChanges.size > MAX_PENDING_CHANGES) {
      this.pendingChanges.clear();
      this.onInvalidate();
      return false;
    }
    return true;
  }

  async prepareForNewConnection(connectionRoot: string, signal: AbortSignal): Promise<void> {
    this.pendingChanges.clear();
    this.stopWatcher();
    if (this.server.invalidateOnStructureChange) {
      // 根因：csharp-ls 的临时 Navigation.csproj 在启动时按 <Compile Include> 静态求值，新建/删除 .cs 不会并入项目集。
      // 修复依据：启动前记录有界已知文件集，后续任何不在集合内的 .cs 出现或已知文件消失即触发整槽重建。
      this.knownFiles = await collectKnownFiles(connectionRoot, this.watchedExtensions, signal);
      this.structureTrackingExact = this.knownFiles !== undefined;
    } else {
      this.knownFiles = undefined;
      this.structureTrackingExact = false;
    }
  }

  startWatching(connectionRoot: string): boolean {
    this.stopWatcher();
    if (this.server.reuse === false || !this.server.watchMode) return true;
    if (!supportsRecursiveWatch()) return false;
    try {
      const watcher = watch(
        connectionRoot,
        { recursive: true, persistent: false },
        (_eventType, filename) => {
          if (this.watcher !== watcher) return;
          if (!filename) {
            this.onInvalidate();
            return;
          }
          const rel = filename;
          if (!rel || isIgnoredWatchPath(rel)) return;
          const absPath = join(connectionRoot, rel);
          if (isManifestPath(rel)) {
            if (!this.consumeSelfNotified(absPath, SELF_NOTIFY_INVALIDATE_ECHO_MS)) {
              this.onInvalidate();
            }
            return;
          }
          if (!this.watchedExtensions.has(extname(rel).toLowerCase())) return;
          if (this.server.watchMode === "invalidate" || this.isNewStructureFile(absPath)) {
            if (!this.consumeSelfNotified(absPath, SELF_NOTIFY_INVALIDATE_ECHO_MS)) {
              this.onInvalidate();
            }
            return;
          }
          // 正在执行查询时，仅忽略刚由本会话 Edit/Write 发出的自身回声（300ms/至多 2 次）；外部并发改写须立刻失效。
          if (this.isActive()) {
            if (this.consumeSelfNotified(absPath, SELF_NOTIFY_ACTIVE_ECHO_MS)) return;
            this.onInvalidate();
            return;
          }
          this.queueChange(absPath);
        },
      );
      watcher.on("error", () => {
        if (this.watcher !== watcher) return;
        this.stopWatcher();
        this.onInvalidate();
      });
      this.watcher = watcher;
      return true;
    } catch {
      return false;
    }
  }

  /** 返回 true 表示触发了整槽 invalidate（例如清单变更、结构增删或活跃查询期并发修改）。 */
  notifyFilesChanged(paths: readonly string[], hasConnection: boolean): boolean {
    if (!hasConnection && !this.isActive()) return false;
    let invalidated = false;
    for (const rawPath of paths) {
      if (!rawPath) continue;
      const absPath = resolve(rawPath);
      const relRoot = relativeWithinWatchRoot(this.root, absPath);
      const relServer = relativeWithinWatchRoot(this.serverRoot, absPath);
      const rel = relServer ?? relRoot;
      if (rel === undefined) continue;
      if (rel && isIgnoredWatchPath(rel)) continue;
      if (isManifestPath(absPath)) {
        this.markSelfNotified(absPath);
        this.onInvalidate();
        return true;
      }
      if (!this.watchedExtensions.has(extname(absPath).toLowerCase())) continue;
      this.markSelfNotified(absPath);
      if (
        this.server.reuse === false ||
        this.server.watchMode === "invalidate" ||
        this.isNewStructureFile(absPath) ||
        this.isActive()
      ) {
        this.onInvalidate();
        return true;
      }
      if (!this.queueChange(absPath)) {
        invalidated = true;
        break;
      }
    }
    return invalidated;
  }

  /** 返回 "restart" 表示结构敏感服务检测到已跟踪文件被删除，调用方应在查询前重建连接。 */
  async flush(
    connection: LanguageConnection,
    signal: AbortSignal,
    activeTargetUri?: string,
  ): Promise<"ok" | "restart"> {
    if (!this.pendingChanges.size) return "ok";
    const snapshot = [...this.pendingChanges.entries()].map(([uri, item]) => ({
      uri,
      absPath: item.absPath,
      seq: item.seq,
    }));
    const resolved = await Promise.all(
      snapshot.map(async ({ uri, absPath }) => {
        const exists = await stat(absPath).then(
          (info) => info.isFile(),
          () => false,
        );
        return { uri, exists, type: exists ? 2 : 3 };
      }),
    );
    signal.throwIfAborted();
    if (connection.failure) return "ok";
    for (const { uri, seq } of snapshot) {
      if (this.pendingChanges.get(uri)?.seq === seq) this.pendingChanges.delete(uri);
    }
    if (this.server.invalidateOnStructureChange && resolved.some((item) => !item.exists)) {
      this.pendingChanges.clear();
      return "restart";
    }
    // 无版本推送诊断服务（如 JDT LS）在紧随其后的 didOpen 已携带最新正文，跳过同文件 Changed 通知避免双推送竞态。
    const changes = resolved
      .filter(
        (item) =>
          !(
            this.server.allowUnversionedPushDiagnostics &&
            item.exists &&
            item.uri === activeTargetUri
          ),
      )
      .map(({ uri, type }) => ({ uri, type }));
    if (changes.length) connection.notify("workspace/didChangeWatchedFiles", { changes });
    return "ok";
  }

  stopWatcher() {
    if (!this.watcher) return;
    const current = this.watcher;
    this.watcher = undefined;
    try {
      current.close();
    } catch (closeError) {
      // 关闭已出错的句柄时忽略重复关闭异常。
      void closeError;
    }
  }

  stop() {
    this.stopWatcher();
    this.pendingChanges.clear();
    this.knownFiles = undefined;
    this.structureTrackingExact = false;
  }
}
