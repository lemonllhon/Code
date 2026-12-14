import { watch, type FSWatcher } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { LanguageConnection } from "./connection.js";
import type { InstalledLspServer } from "./server.js";
import {
  buildWatchIgnoredDirs,
  collectWorkspaceSnapshot,
  COMMON_IGNORED_DIRS,
  hasAncestorNodeModules,
  isIgnoredWatchPath,
  isManifestPath,
  isNodeModulesTypePath,
  normalizeWatchPath,
  relativeWithinWatchRoot,
  supportsRecursiveWatch,
} from "./workspace-watch-paths.js";

export {
  buildWatchIgnoredDirs,
  isIgnoredWatchPath,
  isManifestPath,
  isNodeModulesTypePath,
  supportsRecursiveWatch,
};

const MAX_PENDING_CHANGES = 128;
const MAX_PENDING_DIR_CHECKS = 64;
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
  private nodeModulesRoot?: string;
  private readonly watchedExtensions: ReadonlySet<string>;
  private readonly watchIgnoredDirs: ReadonlySet<string>;
  private readonly pendingChanges = new Map<string, { absPath: string; seq: number }>();
  private readonly pendingDirChecks = new Map<string, string>();
  private readonly selfNotified = new Map<string, { at: number; remaining: number }>();
  private knownDirs?: Set<string>;
  private knownDirsTruncated = false;
  private knownFiles?: Set<string>;
  private structureTrackingExact = false;
  private seq = 0;

  constructor(
    private readonly server: InstalledLspServer,
    private readonly root: string,
    private readonly serverRoot: string,
    private readonly isActive: () => boolean,
    private readonly onInvalidate: (reason?: "dependency_watch" | "explicit") => void,
  ) {
    this.watchedExtensions = collectWatchedExtensions(server);
    this.watchIgnoredDirs = buildWatchIgnoredDirs(server.watchIgnoredDirs);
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

  private isResourceChange(path: string, eventType?: string): boolean {
    // go:embed 匹配任意后缀，增删和重命名会改变匹配集合；显式通知无法区分增删。
    return (
      this.server.projectRootMode === "go" &&
      eventType !== "change" &&
      !this.watchedExtensions.has(extname(path).toLowerCase())
    );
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

  private queueDirCheck(absPath: string) {
    const key = normalizeWatchPath(absPath);
    if (this.pendingDirChecks.has(key)) return;
    this.pendingDirChecks.set(key, resolve(absPath));
    if (this.pendingDirChecks.size > MAX_PENDING_DIR_CHECKS) {
      this.pendingDirChecks.clear();
      this.onInvalidate();
    }
  }

  private trackAncestorDirs(connectionRoot: string, absPath: string) {
    if (!this.knownDirs) return;
    const normalizedRoot = normalizeWatchPath(connectionRoot);
    let current = dirname(resolve(absPath));
    while (normalizeWatchPath(current) !== normalizedRoot) {
      const rel = relativeWithinWatchRoot(connectionRoot, current);
      if (!rel || isIgnoredWatchPath(rel, this.watchIgnoredDirs)) break;
      const key = normalizeWatchPath(current);
      if (this.knownDirs.has(key)) break;
      this.knownDirs.add(key);
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  async prepareForNewConnection(connectionRoot: string, signal: AbortSignal): Promise<void> {
    this.pendingChanges.clear();
    this.pendingDirChecks.clear();
    this.stopWatcher();
    const shouldTrack =
      (this.server.reuse !== false && Boolean(this.server.watchMode)) ||
      Boolean(this.server.invalidateOnStructureChange);
    this.nodeModulesRoot = undefined;
    if (shouldTrack && this.server.watchNodeModulesTypes) {
      if (await hasAncestorNodeModules(connectionRoot, signal)) return;
      this.nodeModulesRoot = connectionRoot;
    }
    if (shouldTrack) {
      // 根因：仅按文件扩展名过滤 fs.watch 会静默跳过整目录重命名/移动/删除，且 csharp-ls 临时工程在启动时静态求值 .cs 列表。
      // 修复依据：单次受限遍历记录已知目录集（以及结构敏感服务的已知文件集），目录级重命名可直接识别并失效重建。
      const snapshot = await collectWorkspaceSnapshot(
        connectionRoot,
        this.watchedExtensions,
        this.watchIgnoredDirs,
        Boolean(this.server.invalidateOnStructureChange),
        signal,
      );
      this.knownDirs = snapshot.dirs;
      this.knownDirsTruncated = snapshot.dirsTruncated;
      this.knownFiles = snapshot.files;
      this.structureTrackingExact = snapshot.files !== undefined;
    } else {
      this.knownDirs = undefined;
      this.knownDirsTruncated = false;
      this.knownFiles = undefined;
      this.structureTrackingExact = false;
    }
  }

  startWatching(connectionRoot: string): boolean {
    this.stopWatcher();
    if (this.server.reuse === false || !this.server.watchMode) return true;
    if (!supportsRecursiveWatch() || (this.server.watchNodeModulesTypes && !this.nodeModulesRoot))
      return false;
    try {
      const watcher = watch(
        connectionRoot,
        { recursive: true, persistent: false },
        (eventType, filename) => {
          if (this.watcher !== watcher) return;
          if (!filename) {
            this.onInvalidate();
            return;
          }
          const rel = filename;
          const absPath = join(connectionRoot, rel);
          const packageChange =
            this.server.watchNodeModulesTypes && isNodeModulesTypePath(rel, eventType);
          if (!packageChange && isIgnoredWatchPath(rel, this.watchIgnoredDirs)) return;
          if (packageChange || this.isResourceChange(rel, eventType) || isManifestPath(rel)) {
            if (this.consumeSelfNotified(absPath, SELF_NOTIFY_INVALIDATE_ECHO_MS)) return;
            const dependency =
              packageChange || !isManifestPath(rel) || this.server.projectRootMode === "clangd";
            this.onInvalidate(dependency && this.isActive() ? "dependency_watch" : "explicit");
            return;
          }
          if (!this.watchedExtensions.has(extname(rel).toLowerCase())) {
            // 根因：目录重命名/删除/迁入事件不带源码后缀，此前直接 return 导致 gopls/csharp-ls 沿用旧包索引。
            // 修复依据：命中已知目录的 rename 立即整槽失效；其余 rename 路径挂入延迟目录核验，避免误伤无后缀普通文件。
            if (eventType === "rename") {
              if (this.knownDirs?.has(normalizeWatchPath(absPath))) {
                this.onInvalidate();
                return;
              }
              this.queueDirCheck(absPath);
            }
            return;
          }
          this.trackAncestorDirs(connectionRoot, absPath);
          if (this.server.watchMode === "invalidate" || this.isNewStructureFile(absPath)) {
            if (!this.consumeSelfNotified(absPath, SELF_NOTIFY_INVALIDATE_ECHO_MS)) {
              this.onInvalidate(this.isActive() ? "dependency_watch" : "explicit");
            }
            return;
          }
          // 正在执行查询时，仅忽略刚由本会话 Edit/Write 发出的自身回声（300ms/至多 2 次）；外部并发改写须立刻失效。
          // 标记为 dependency_watch，供复用槽位在目标文件磁盘未变时于首次尝试安全断开并重试一次，消除晚到监视事件偶发 source_changed。
          if (this.isActive()) {
            if (this.consumeSelfNotified(absPath, SELF_NOTIFY_ACTIVE_ECHO_MS)) return;
            this.onInvalidate("dependency_watch");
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
      if (this.server.watchNodeModulesTypes && rel && isNodeModulesTypePath(rel, "rename")) {
        this.markSelfNotified(absPath);
        this.onInvalidate();
        return true;
      }
      // 显式写入通知仅跳过通用 VCS/依赖/IDE 目录，不因语言构建目录名（如 bin/build）吞掉明确写入的源码路径。
      if (rel && isIgnoredWatchPath(rel, COMMON_IGNORED_DIRS)) continue;
      if (this.knownDirs?.has(normalizeWatchPath(absPath))) {
        this.onInvalidate();
        return true;
      }
      if (isManifestPath(absPath) || this.isResourceChange(absPath)) {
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

  /** 返回 "restart" 表示结构敏感服务检测到已跟踪文件被删除或工作区发生目录级迁入/变更，调用方应在查询前重建连接。 */
  async flush(
    connection: LanguageConnection,
    signal: AbortSignal,
    activeTargetUri?: string,
  ): Promise<"ok" | "restart"> {
    // 根外安装不会产生本槽的监视事件，热查询前必须重新判断覆盖范围。
    if (this.nodeModulesRoot && (await hasAncestorNodeModules(this.nodeModulesRoot, signal))) {
      return "restart";
    }
    if (this.pendingDirChecks.size) {
      const checks = [...this.pendingDirChecks.entries()];
      this.pendingDirChecks.clear();
      const probed = await Promise.all(
        checks.map(async ([key, absPath]) => {
          const info = await stat(absPath).catch(() => undefined);
          if (!info) return { key, kind: "missing" as const, nonEmpty: false };
          if (!info.isDirectory()) return { key, kind: "file" as const, nonEmpty: false };
          const entries = await readdir(absPath).catch(() => []);
          return { key, kind: "dir" as const, nonEmpty: entries.length > 0 };
        }),
      );
      signal.throwIfAborted();
      if (connection.failure) return "ok";
      for (const item of probed) {
        if (item.kind === "dir") {
          this.knownDirs?.add(item.key);
          if (item.nonEmpty) {
            this.pendingChanges.clear();
            return "restart";
          }
        } else if (item.kind === "missing" && this.knownDirsTruncated) {
          this.pendingChanges.clear();
          return "restart";
        }
      }
    }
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
    this.pendingDirChecks.clear();
    this.knownDirs = undefined;
    this.knownDirsTruncated = false;
    this.knownFiles = undefined;
    this.structureTrackingExact = false;
  }
}
