import { readdir, stat } from "node:fs/promises";
import type { LanguageConnection } from "./connection.js";
import type { InstalledLspServer } from "./server.js";
import { hasAncestorNodeModules, normalizeWatchPath } from "./workspace-watch-paths.js";

export interface WatchFlushContext {
  server: InstalledLspServer;
  nodeModulesRoot?: string;
  pendingDirChecks: Map<string, string>;
  pendingChanges: Map<string, { absPath: string; seq: number }>;
  knownDirs?: Set<string>;
  knownDirsTruncated: boolean;
  knownFiles?: Set<string>;
  hasFileBaseline?: (path: string) => boolean;
}

/** 刷新槽位挂起的目录核验与文件变更，返回 "restart" 表示必须重建语言服务连接。 */
export async function flushPendingWatchUpdates(
  ctx: WatchFlushContext,
  connection: LanguageConnection,
  signal: AbortSignal,
  activeTargetUri?: string,
): Promise<"ok" | "restart"> {
  if (ctx.nodeModulesRoot && (await hasAncestorNodeModules(ctx.nodeModulesRoot, signal))) {
    return "restart";
  }
  if (ctx.pendingDirChecks.size) {
    const checks = [...ctx.pendingDirChecks.entries()];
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
    for (const [key] of checks) ctx.pendingDirChecks.delete(key);
    if (connection.failure) return "ok";
    for (const item of probed) {
      if (item.kind === "dir") {
        ctx.knownDirs?.add(item.key);
        if (item.nonEmpty) {
          ctx.pendingChanges.clear();
          return "restart";
        }
      } else if (item.kind === "missing" && ctx.knownDirsTruncated) {
        ctx.pendingChanges.clear();
        return "restart";
      }
    }
  }
  if (!ctx.pendingChanges.size) return "ok";
  const snapshot = [...ctx.pendingChanges.entries()].map(([uri, item]) => ({
    uri,
    absPath: item.absPath,
    seq: item.seq,
  }));
  const resolved = await Promise.all(
    snapshot.map(async ({ uri, absPath }) => {
      const exists = await stat(absPath).then(
        (info) => info.isFile(),
        (error: NodeJS.ErrnoException) =>
          error.code === "ENOENT" || error.code === "ENOTDIR" ? false : undefined,
      );
      const normKey = normalizeWatchPath(absPath);
      // 只从已确认的快照推断新建。忽略目录或快照截断时不应把所有修改都误报成新建。
      const created =
        exists &&
        ctx.knownFiles &&
        !ctx.knownFiles.has(normKey) &&
        ctx.hasFileBaseline?.(absPath) !== false;
      return { uri, exists, normKey, type: !exists ? 3 : created ? 1 : 2 };
    }),
  );
  signal.throwIfAborted();
  if (connection.failure) return "ok";
  // 访问失败不代表删除，失去文件状态时重建连接以重新同步。
  if (resolved.some((item) => item.exists === undefined)) return "restart";
  for (const { uri, seq } of snapshot) {
    if (ctx.pendingChanges.get(uri)?.seq === seq) ctx.pendingChanges.delete(uri);
  }
  if (
    (ctx.server.invalidateOnStructureChange || ctx.server.projectRootMode === "go") &&
    resolved.some((item) => !item.exists)
  ) {
    ctx.pendingChanges.clear();
    return "restart";
  }
  // 无版本推送诊断服务（如 JDT LS）在紧随其后的 didOpen 已携带最新正文，跳过同文件 Changed 通知避免双推送竞态。
  const changes = resolved
    .filter(
      (item) =>
        !(
          ctx.server.allowUnversionedPushDiagnostics &&
          item.exists &&
          item.uri === activeTargetUri
        ),
    )
    .map(({ uri, type }) => ({ uri, type }));
  if (changes.length) connection.notify("workspace/didChangeWatchedFiles", { changes });
  // 新建和删除都在本轮交付后生效，避免多次入队提前覆盖新建、删除后重建误判为修改。
  for (const item of resolved) {
    if (item.type === 1) ctx.knownFiles?.add(item.normKey);
    else if (!item.exists) ctx.knownFiles?.delete(item.normKey);
  }
  return "ok";
}
