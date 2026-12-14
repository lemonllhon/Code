import { watch, type FSWatcher } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { LanguageConnection } from "./connection.js";
import type { InstalledLspServer } from "./server.js";

const MAX_PENDING_CHANGES = 128;
const SELF_NOTIFY_ACTIVE_ECHO_MS = 1500;
const SELF_NOTIFY_INVALIDATE_ECHO_MS = 500;
const isWindows = process.platform === "win32";

const IGNORED_WATCH_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  "build",
  "out",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  "obj",
  "bin",
  ".dart_tool",
  ".gradle",
  ".idea",
  ".lcode",
  ".next",
  ".turbo",
]);

const MANIFEST_FILENAMES = new Set([
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "tsconfig.json",
  "jsconfig.json",
  "pyproject.toml",
  "pyrightconfig.json",
  "setup.py",
  "setup.cfg",
  "requirements.txt",
  "poetry.lock",
  "uv.lock",
  "pdm.lock",
  "pipfile",
  "pipfile.lock",
  "go.mod",
  "go.sum",
  "go.work",
  "go.work.sum",
  "cargo.toml",
  "cargo.lock",
  "rust-toolchain",
  "rust-toolchain.toml",
  "compile_commands.json",
  "compile_flags.txt",
  "cmakelists.txt",
  "meson.build",
  "composer.json",
  "composer.lock",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
  "gradle.properties",
  ".classpath",
  ".project",
  "global.json",
  "directory.build.props",
  "directory.build.targets",
  "directory.packages.props",
  "packages.lock.json",
  "nuget.config",
  "pubspec.yaml",
  "pubspec.lock",
  "analysis_options.yaml",
]);

const MANIFEST_EXTENSIONS = new Set([
  ".csproj",
  ".sln",
  ".slnx",
  ".fsproj",
  ".vbproj",
  ".props",
  ".targets",
]);

/** 仅 Windows 与 macOS 提供原生单句柄递归 fs.watch；Linux 需遍历子目录占用 inotify 句柄故保守关闭。 */
export function supportsRecursiveWatch(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32" || platform === "darwin";
}

export function isIgnoredWatchPath(relPath: string): boolean {
  const parts = relPath.split(/[/\\]+/u);
  return parts.some((part) => part.length > 0 && IGNORED_WATCH_DIRS.has(part.toLowerCase()));
}

export function isManifestPath(filePath: string): boolean {
  const name = basename(filePath).toLowerCase();
  if (MANIFEST_FILENAMES.has(name)) return true;
  if (/^(?:ts|js)config(?:\.[^.]+)?\.json$/u.test(name)) return true;
  return MANIFEST_EXTENSIONS.has(extname(name));
}

function normalizeForCompare(filePath: string): string {
  const resolved = resolve(filePath);
  return isWindows ? resolved.toLowerCase() : resolved;
}

function relativeWithin(root: string, target: string): string | undefined {
  const rel = relative(normalizeForCompare(root), normalizeForCompare(target));
  if (rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`))) {
    return rel;
  }
  return undefined;
}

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
 * - 接收 Edit/Write 写入路径通知，普通源码变更走热同步不杀进程，清单/锁文件或并发修改则失效重建。
 */
export class SlotFileChangeTracker {
  private watcher?: FSWatcher;
  private readonly watchedExtensions: ReadonlySet<string>;
  private readonly pendingChanges = new Map<string, { absPath: string; seq: number }>();
  private readonly selfNotified = new Map<string, number>();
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
      for (const [key, at] of this.selfNotified) {
        if (now - at > SELF_NOTIFY_ACTIVE_ECHO_MS) this.selfNotified.delete(key);
      }
    }
    this.selfNotified.set(normalizeForCompare(absPath), now);
  }

  private wasRecentlySelfNotified(absPath: string, windowMs: number): boolean {
    const key = normalizeForCompare(absPath);
    const at = this.selfNotified.get(key);
    if (at === undefined) return false;
    if (performance.now() - at <= windowMs) return true;
    this.selfNotified.delete(key);
    return false;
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

  resetForNewConnection() {
    this.pendingChanges.clear();
    this.stopWatcher();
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
            if (!this.wasRecentlySelfNotified(absPath, SELF_NOTIFY_INVALIDATE_ECHO_MS)) {
              this.onInvalidate();
            }
            return;
          }
          if (!this.watchedExtensions.has(extname(rel).toLowerCase())) return;
          if (this.server.watchMode === "invalidate") {
            if (!this.wasRecentlySelfNotified(absPath, SELF_NOTIFY_INVALIDATE_ECHO_MS)) {
              this.onInvalidate();
            }
            return;
          }
          // 正在执行查询时，仅忽略刚由本会话 Edit/Write 发出的自身回声；外部并发改写须立刻使在途结果失效。
          if (this.isActive()) {
            if (this.wasRecentlySelfNotified(absPath, SELF_NOTIFY_ACTIVE_ECHO_MS)) return;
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

  /** 返回 true 表示触发了整槽 invalidate（例如清单变更或活跃查询期并发修改）。 */
  notifyFilesChanged(paths: readonly string[], hasConnection: boolean): boolean {
    if (!hasConnection && !this.isActive()) return false;
    let invalidated = false;
    for (const rawPath of paths) {
      if (!rawPath) continue;
      const absPath = resolve(rawPath);
      const relRoot = relativeWithin(this.root, absPath);
      const relServer = relativeWithin(this.serverRoot, absPath);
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

  async flush(connection: LanguageConnection, signal: AbortSignal): Promise<void> {
    if (!this.pendingChanges.size) return;
    const snapshot = [...this.pendingChanges.entries()].map(([uri, item]) => ({
      uri,
      absPath: item.absPath,
      seq: item.seq,
    }));
    const changes = await Promise.all(
      snapshot.map(async ({ uri, absPath }) => {
        const exists = await stat(absPath).then(
          (info) => info.isFile(),
          () => false,
        );
        return { uri, type: exists ? 2 : 3 };
      }),
    );
    signal.throwIfAborted();
    if (connection.failure) return;
    for (const { uri, seq } of snapshot) {
      if (this.pendingChanges.get(uri)?.seq === seq) this.pendingChanges.delete(uri);
    }
    connection.notify("workspace/didChangeWatchedFiles", { changes });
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
  }
}
