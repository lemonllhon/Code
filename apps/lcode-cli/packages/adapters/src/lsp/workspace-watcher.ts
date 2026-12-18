import { watch, type FSWatcher } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { LanguageConnection } from "./connection.js";
import type { InstalledLspServer } from "./server.js";
import { flushPendingWatchUpdates } from "./workspace-watch-flush.js";
import {
  collectWatchedExtensions,
  isLcodeAtomicTempPath,
  SelfNotifyEchoFilter,
  WinWatchChangeVerifier,
} from "./workspace-watch-verify.js";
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
  private readonly selfNotified = new SelfNotifyEchoFilter();
  private readonly changeVerifier = new WinWatchChangeVerifier();
  private knownDirs?: Set<string>;
  private knownDirsTruncated = false;
  private knownFiles?: Set<string>;
  private seq = 0;

  constructor(
    private readonly server: InstalledLspServer,
    private readonly root: string,
    private readonly serverRoot: string,
    private readonly isActive: () => boolean,
    private readonly onInvalidate: (
      reason?: "dependency_watch" | "explicit",
      watchEventSeq?: number,
    ) => void,
  ) {
    this.watchedExtensions = collectWatchedExtensions(server);
    this.watchIgnoredDirs = buildWatchIgnoredDirs(server.watchIgnoredDirs);
  }

  // 空闲时源码变更只入热同步队列，不推进槽位代次；等待授权的结果也需识别这些事件。
  get revision() {
    return this.seq;
  }
  get currentWatchEventSeq() {
    return this.changeVerifier.currentEventSeq;
  }
  settleVerifications(signal?: AbortSignal): Promise<void> {
    return this.changeVerifier.settle(signal);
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

  private dispatchVerifiedChange(
    watcher: FSWatcher,
    eventType: string,
    absPath: string,
    normPath: string,
    confirm: (watchEventSeq?: number) => void,
  ): void {
    if (process.platform === "win32" && eventType === "change") {
      this.changeVerifier.verify(absPath, normPath, () => this.watcher === watcher, confirm);
      return;
    }
    confirm();
  }

  private handleWatchEvent(
    watcher: FSWatcher,
    connectionRoot: string,
    eventType: string,
    filename: string | null,
  ): void {
    if (this.watcher !== watcher) return;
    if (!filename) {
      this.onInvalidate();
      return;
    }
    const absPath = join(connectionRoot, filename);
    const normPath = normalizeWatchPath(absPath);
    // 根因：LCode 原子写盘先写 `<file>.tmp.<pid>.<hex>` 再 rename 覆盖，大仓目录快照截断时其消失会被当成未知目录删除触发整槽重启。
    // 修复依据：排除非已知目录的 LCode 原子临时文件，避免每次 Edit/Write 误杀热语言服务与 gopls。
    if (isLcodeAtomicTempPath(filename) && !this.knownDirs?.has(normPath)) return;
    if (this.server.watchIgnoredPaths?.length) {
      const relServer = relativeWithinWatchRoot(this.serverRoot, absPath);
      if (relServer && isIgnoredWatchPrefix(relServer, this.server.watchIgnoredPaths)) return;
    }
    const packageChange = Boolean(
      (this.server.watchNodeModulesTypes && isNodeModulesTypePath(filename, eventType)) ||
      (this.server.watchComposerVendorTypes &&
        isComposerVendorPath(filename, this.composerVendorPrefixes, eventType)),
    );
    const resourceChange = this.isResourceChange(filename, eventType);
    if (!packageChange && !resourceChange && isIgnoredWatchPath(filename, this.watchIgnoredDirs))
      return;
    if (packageChange || resourceChange || isManifestPath(filename)) {
      if (this.selfNotified.consume(absPath)) return;
      const dep =
        packageChange || !isManifestPath(filename) || this.server.projectRootMode === "clangd";
      const wasActive = this.isActive();
      this.dispatchVerifiedChange(watcher, eventType, absPath, normPath, (seq) =>
        this.onInvalidate(dep && wasActive ? "dependency_watch" : "explicit", seq),
      );
      return;
    }
    if (!this.watchedExtensions.has(extname(filename).toLowerCase())) {
      // 目录重命名/删除/迁入事件不带源码后缀：命中已知目录立即失效，其余挂入延迟目录核验。
      if (eventType === "rename") {
        if (this.knownDirs?.has(normPath)) this.onInvalidate();
        else this.queueDirCheck(absPath);
      }
      return;
    }
    if (this.server.watchMode === "invalidate" || this.requiresStructureReload(absPath)) {
      if (this.selfNotified.consume(absPath)) return;
      const wasActive = this.isActive();
      this.dispatchVerifiedChange(watcher, eventType, absPath, normPath, (seq) => {
        this.trackAncestorDirs(connectionRoot, absPath);
        this.onInvalidate(wasActive ? "dependency_watch" : "explicit", seq);
      });
      return;
    }
    // 跳过刚由本会话 Edit/Write 通过 notifyFilesChanged 登记过的自身回声，防止空闲与紧随查询交界处的异步 stat 误触发失效。
    if (this.selfNotified.consume(absPath)) {
      this.trackAncestorDirs(connectionRoot, absPath);
      return;
    }
    // 空闲期到达的普通源码变更会在紧随查询的 prepareSlotRun.settleWatchVerifications() 阶段落定并入 pendingChanges，
    // 随后由 flushWatchedChanges 热同步给复用连接，避免误触发整槽重启。
    const wasActive = this.isActive();
    this.dispatchVerifiedChange(watcher, eventType, absPath, normPath, (seq) => {
      this.trackAncestorDirs(connectionRoot, absPath);
      if (wasActive) this.onInvalidate("dependency_watch", seq);
      else this.queueChange(absPath);
    });
  }

  startWatching(connectionRoot: string): boolean {
    this.stopWatcher();
    if (this.server.reuse === false || !this.server.watchMode) return true;
    if (!supportsRecursiveWatch() || (this.server.watchNodeModulesTypes && !this.nodeModulesRoot))
      return false;
    try {
      this.changeVerifier.reset(Date.now());
      const watcher = watch(
        connectionRoot,
        { recursive: true, persistent: false },
        (eventType, filename) =>
          this.handleWatchEvent(watcher, connectionRoot, eventType, filename),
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
        this.selfNotified.mark(absPath);
        this.onInvalidate(this.isActive() ? "dependency_watch" : "explicit");
        return true;
      }
      if (this.isResourceChange(relRoot ?? rel)) {
        this.selfNotified.mark(absPath);
        this.onInvalidate(this.isActive() ? "dependency_watch" : "explicit");
        return true;
      }
      if (rel && isIgnoredWatchPath(rel, COMMON_IGNORED_DIRS)) continue;
      if (this.knownDirs?.has(normalizeWatchPath(absPath))) {
        this.onInvalidate();
        return true;
      }
      if (isManifestPath(absPath)) {
        this.selfNotified.mark(absPath);
        this.onInvalidate();
        return true;
      }
      if (!this.watchedExtensions.has(extname(absPath).toLowerCase())) continue;
      this.selfNotified.mark(absPath);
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
  async flush(
    connection: LanguageConnection,
    signal: AbortSignal,
    activeTargetUri?: string,
  ): Promise<"ok" | "restart"> {
    await this.changeVerifier.settle(signal);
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
    this.changeVerifier.reset(0);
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
