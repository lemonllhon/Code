import { watch, type FSWatcher } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { LanguageConnection } from "./connection.js";
import type { InstalledLspServer } from "./server.js";
import { flushPendingWatchUpdates } from "./workspace-watch-flush.js";
import {
  buildWatchIgnoredDirs,
  collectWorkspaceSnapshot,
  COMMON_IGNORED_DIRS,
  hasAncestorNodeModules,
  isComposerVendorPath,
  isGoDependencyContentPath,
  isGoEmbedResourcePath,
  isIgnoredWatchPath,
  isIgnoredWatchPrefix,
  isManifestPath,
  isNodeModulesTypePath,
  normalizeWatchPath,
  relativeWithinWatchRoot,
  supportsRecursiveWatch,
} from "./workspace-watch-paths.js";

export {
  buildWatchIgnoredDirs,
  isComposerVendorPath,
  isGoEmbedResourcePath,
  isIgnoredWatchPath,
  isIgnoredWatchPrefix,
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
  private composerVendorPrefixes: string[] = [];
  private externalDependencyRisk = false;
  private readonly watchedExtensions: ReadonlySet<string>;
  private readonly watchIgnoredDirs: ReadonlySet<string>;
  private readonly pendingChanges = new Map<string, { absPath: string; seq: number }>();
  private readonly pendingDirChecks = new Map<string, string>();
  private readonly selfNotified = new Map<string, { at: number; remaining: number }>();
  private knownDirs?: Set<string>;
  private knownDirsTruncated = false;
  private knownFiles?: Set<string>;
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

  // 空闲时源码变更只入热同步队列，不推进槽位代次；等待授权的结果也需识别这些事件。
  get revision() {
    return this.seq;
  }

  hasExternalDependencyRisk(): boolean {
    return this.externalDependencyRisk;
  }

  private isResourceChange(path: string, eventType?: string): boolean {
    if (this.server.projectRootMode !== "go") return false;
    return eventType === "change" ? isGoDependencyContentPath(path) : isGoEmbedResourcePath(path);
  }

  private tracksStructure(): boolean {
    return Boolean(this.server.invalidateOnStructureChange) || this.server.projectRootMode === "go";
  }

  private requiresStructureReload(absPath: string): boolean {
    // 快照超限或扫描失败时无法区分新增与修改；把新 .go 模板当 Changed 推送，
    // gopls 不会重新匹配 //go:embed。两种通知都仅对快照中确认存在的源码热同步。
    return this.tracksStructure() && !this.knownFiles?.has(normalizeWatchPath(absPath));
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
    this.seq++;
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
    // 连接重建时清空自身回声表，防止前一次连接的 300ms 抑制窗口吞掉新连接后的外部删改事件。
    this.selfNotified.clear();
    this.stopWatcher();
    const shouldTrack =
      (this.server.reuse !== false && Boolean(this.server.watchMode)) ||
      Boolean(this.server.invalidateOnStructureChange);
    this.nodeModulesRoot = undefined;
    this.composerVendorPrefixes = [];
    this.externalDependencyRisk = false;
    if (shouldTrack && this.server.watchNodeModulesTypes) {
      if (await hasAncestorNodeModules(connectionRoot, signal)) return;
      this.nodeModulesRoot = connectionRoot;
    }
    if (shouldTrack) {
      const snapshot = await collectWorkspaceSnapshot(
        connectionRoot,
        this.watchedExtensions,
        this.watchIgnoredDirs,
        this.tracksStructure(),
        signal,
        {
          serverRoot: this.serverRoot,
          ignoredPaths: this.server.watchIgnoredPaths,
          watchComposerVendorTypes: this.server.watchComposerVendorTypes,
        },
      );
      this.knownDirs = snapshot.dirs;
      this.knownDirsTruncated = snapshot.dirsTruncated;
      this.knownFiles = snapshot.files;
      this.composerVendorPrefixes = snapshot.composerVendorPrefixes ?? [];
      this.externalDependencyRisk = Boolean(snapshot.hasExternalComposerDep);
    } else {
      this.knownDirs = undefined;
      this.knownDirsTruncated = false;
      this.knownFiles = undefined;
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
          if (this.server.watchIgnoredPaths?.length) {
            const relServer = relativeWithinWatchRoot(this.serverRoot, absPath);
            if (relServer && isIgnoredWatchPrefix(relServer, this.server.watchIgnoredPaths)) return;
          }
          const packageChange = Boolean(
            (this.server.watchNodeModulesTypes && isNodeModulesTypePath(rel, eventType)) ||
            (this.server.watchComposerVendorTypes &&
              isComposerVendorPath(rel, this.composerVendorPrefixes, eventType)),
          );
          const resourceChange = this.isResourceChange(rel, eventType);
          if (!packageChange && !resourceChange && isIgnoredWatchPath(rel, this.watchIgnoredDirs)) {
            return;
          }
          if (packageChange || resourceChange || isManifestPath(rel)) {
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
          if (this.server.watchMode === "invalidate" || this.requiresStructureReload(absPath)) {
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
      if (relServer && isIgnoredWatchPrefix(relServer, this.server.watchIgnoredPaths)) continue;
      const packageChange = Boolean(
        (this.server.watchNodeModulesTypes && rel && isNodeModulesTypePath(rel, "rename")) ||
        (this.server.watchComposerVendorTypes &&
          (relRoot ?? rel) &&
          isComposerVendorPath(relRoot ?? rel, this.composerVendorPrefixes, "rename")),
      );
      if (packageChange) {
        this.markSelfNotified(absPath);
        this.onInvalidate(this.isActive() ? "dependency_watch" : "explicit");
        return true;
      }
      if (this.isResourceChange(relRoot ?? rel)) {
        this.markSelfNotified(absPath);
        this.onInvalidate(this.isActive() ? "dependency_watch" : "explicit");
        return true;
      }
      if (rel && isIgnoredWatchPath(rel, COMMON_IGNORED_DIRS)) continue;
      if (this.knownDirs?.has(normalizeWatchPath(absPath))) {
        this.onInvalidate();
        return true;
      }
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
        this.requiresStructureReload(absPath) ||
        this.isActive()
      ) {
        // 根因：并行写域子智能体通过 Edit/Write 修改兄弟文件触发 notifyFilesChanged 时，此前无条件发硬显式失效，
        // 导致正在查询另一未变文件的兄弟子智能体直接报 source_changed；与 fs.watch 对齐改发软失效，未改目标可重试一次，被改目标仍由磁盘复核拒绝。
        this.onInvalidate(this.isActive() ? "dependency_watch" : "explicit");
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
  flush(
    connection: LanguageConnection,
    signal: AbortSignal,
    activeTargetUri?: string,
  ): Promise<"ok" | "restart"> {
    return flushPendingWatchUpdates(
      {
        server: this.server,
        nodeModulesRoot: this.nodeModulesRoot,
        pendingDirChecks: this.pendingDirChecks,
        pendingChanges: this.pendingChanges,
        knownDirs: this.knownDirs,
        knownDirsTruncated: this.knownDirsTruncated,
        knownFiles: this.knownFiles,
      },
      connection,
      signal,
      activeTargetUri,
    );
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
    this.selfNotified.clear();
    this.composerVendorPrefixes = [];
    this.externalDependencyRisk = false;
    this.knownDirs = undefined;
    this.knownDirsTruncated = false;
    this.knownFiles = undefined;
  }
}
