import { extname, isAbsolute, relative, resolve } from "node:path";
import { freemem, totalmem } from "node:os";
import type {
  LspBatchQuery,
  LspConnectionObserver,
  LspLifecycleObserver,
  LspManager,
  LspQuery,
  LspQueryOptions,
} from "@lcode/contracts";
import type { InstalledLspServer } from "./server.js";
export type { InstalledLspServer } from "./server.js";
import { LspError } from "./documents.js";
import { resolveServerProjectRoot } from "./project-root.js";
import { SLOT_LIMITS } from "./slot-context.js";
import { lspBusyError, lspUnavailableError, ServerSlot, type EvictReason } from "./server-slot.js";
import { isManifestPath } from "./workspace-watcher.js";
import { relativeWithinWatchRoot } from "./workspace-watch-paths.js";

const GIB = 1024 * 1024 * 1024;
const lowMemory = () => freemem() < Math.min(512 * 1024 * 1024, totalmem() / 10);
const changed = () =>
  new LspError("source_changed", "The workspace changed during navigation. Read the file again.");

export interface LspSlotLimits {
  maxServers: number;
  maxHeavyServers: number;
}

/**
 * 按宿主机物理内存自适应分配 LSP 槽位总量与重型服务（heavy: true）子上限：
 * <8 GiB: 4/2, 8-16 GiB: 6/3, 16-32 GiB: 8/4, >=32 GiB: 12/6；支持 LCODE_LSP_MAX_SERVERS 环境变量覆盖。
 */
export function resolveLspSlotLimits(
  totalMemoryBytes: number = totalmem(),
  env: NodeJS.ProcessEnv = process.env,
): LspSlotLimits {
  const ramGiB = totalMemoryBytes / GIB;
  let defaults: LspSlotLimits;
  if (ramGiB < 8) defaults = { maxServers: 4, maxHeavyServers: 2 };
  else if (ramGiB < 16) defaults = { maxServers: 6, maxHeavyServers: 3 };
  else if (ramGiB < 32) defaults = { maxServers: 8, maxHeavyServers: 4 };
  else defaults = { maxServers: 12, maxHeavyServers: 6 };

  const rawOverride = env.LCODE_LSP_MAX_SERVERS?.trim();
  if (rawOverride && /^\d+$/u.test(rawOverride)) {
    const maxServers = Math.min(16, Math.max(2, Number(rawOverride)));
    const maxHeavyServers = Math.max(1, Math.min(maxServers, Math.floor(maxServers / 2)));
    return { maxServers, maxHeavyServers };
  }
  return defaults;
}

export function createLspManager(
  servers: readonly InstalledLspServer[],
  trustedRootFor?: (workspaceRoot: string) => string | undefined,
  underPressure: () => boolean = lowMemory,
  onLspConnection?: LspConnectionObserver,
  onStderr?: (serverId: string, code: string, stderr: string) => void,
  onLifecycleEvent?: LspLifecycleObserver,
  limits?: Partial<LspSlotLimits>,
): LspManager {
  const resolvedLimits = resolveLspSlotLimits();
  const maxServers = Math.max(1, limits?.maxServers ?? resolvedLimits.maxServers);
  const maxHeavyServers = Math.max(
    1,
    Math.min(maxServers, limits?.maxHeavyServers ?? resolvedLimits.maxHeavyServers),
  );
  const slots = new Map<string, ServerSlot>();
  const providers = new Map<string, InstalledLspServer>();
  const slotServers = new Map<string, InstalledLspServer>();
  const ids = new Set<string>();
  for (const server of servers) {
    if (!isAbsolute(server.command) || ids.has(server.id)) throw lspUnavailableError();
    ids.add(server.id);
    const slotKey = server.slotId ?? server.id;
    const existing = slotServers.get(slotKey);
    const merged = existing ? { ...existing.extensions } : {};
    for (const [extension, languageId] of Object.entries(server.extensions)) {
      if (providers.has(extension)) throw lspUnavailableError();
      providers.set(extension, server);
      merged[extension] = languageId;
    }
    slotServers.set(slotKey, {
      ...(existing ?? server),
      extensions: merged,
      inferredExtensions: server.inferredExtensions ?? merged,
    });
  }
  const stopped = new AbortController();
  // 根因：此前使用单一全局 invalidationCount，B 工作区失效或 notifyFilesChanged 会误中断 A 工作区正在执行的工程根解析。
  // 修复依据：仅按工作区根跟踪当前在途的根解析请求，只对命中相同根或路径落入该根的解析标记失效。
  const pendingResolutions = new Set<{
    root: string;
    trustedRoot: string | undefined;
    invalidatedReason: undefined | "shell" | "explicit";
    cargoLookup?: Promise<string>;
  }>();
  const matchesTargetRoot = (
    entry: { root: string; trustedRoot: string | undefined },
    targetRoot: string | undefined,
    canonical: string | undefined,
  ) =>
    !targetRoot ||
    !relative(entry.root, targetRoot) ||
    Boolean(canonical && canonical === entry.trustedRoot);

  async function remove(key: string, slot: ServerSlot, reason: EvictReason = "closed") {
    await slot.close(reason);
    if (slots.get(key) === slot) slots.delete(key);
  }

  async function dispatchSlot<T>(
    request: Pick<
      LspQuery | LspBatchQuery,
      "workspaceRoot" | "filePath" | "workspaceIdentity" | "remoteSessionId"
    >,
    options: LspQueryOptions | undefined,
    run: (slot: ServerSlot, serverId: string) => Promise<T>,
  ): Promise<T> {
    stopped.signal.throwIfAborted();
    const root = resolve(request.workspaceRoot);
    const server = providers.get(extname(request.filePath).toLowerCase());
    const trustedRoot = trustedRootFor?.(root);
    if (trustedRootFor && !trustedRoot)
      throw new LspError("permission_denied", "The workspace root is not trusted.");
    if (!server || !isAbsolute(request.workspaceRoot)) throw lspUnavailableError();
    const slotKey = server.slotId ?? server.id;
    const slotServer = slotServers.get(slotKey)!;
    let serverRoot = root;
    // 若仅在工程根解析期间收到并发非只读 Shell 的软失效，重算一次最新 serverRoot；显式失效或二次失效立即拒绝。
    for (let rootAttempt = 0; slotServer.projectRootMode; rootAttempt++) {
      const signal = options?.signal
        ? AbortSignal.any([options.signal, stopped.signal])
        : stopped.signal;
      signal.throwIfAborted();
      // 工程根定位先于入槽，不能让并发调用绕过槽位上限无限启动 Cargo。
      if (
        slotServer.cargoPath &&
        [...pendingResolutions].filter((p) => p.cargoLookup).length >= SLOT_LIMITS.maxWaiting + 1
      )
        throw lspBusyError();
      const lookup = resolveServerProjectRoot(
        root,
        request.filePath,
        slotServer,
        signal,
        trustedRoot,
      );
      const pending = {
        root,
        trustedRoot,
        cargoLookup: slotServer.cargoPath ? lookup : undefined,
        invalidatedReason: undefined as undefined | "shell" | "explicit",
      };
      pendingResolutions.add(pending);
      try {
        serverRoot = await lookup;
      } finally {
        pendingResolutions.delete(pending);
      }
      if (!pending.invalidatedReason) break;
      if (pending.invalidatedReason === "shell" && rootAttempt === 0) continue;
      throw changed();
    }
    const key = JSON.stringify([
      request.workspaceIdentity?.trim() || root,
      root,
      serverRoot,
      request.remoteSessionId,
      slotKey,
    ]);
    for (;;) {
      options?.signal?.throwIfAborted();
      stopped.signal.throwIfAborted();
      const current = slots.get(key);
      if (current?.stoppedAccepting) {
        await remove(key, current, "closed");
        continue;
      }
      if (current) return run(current, server.id);
      if (slotServer.heavy) {
        const heavySlots = [...slots].filter(([, slot]) => slot.server.heavy);
        if (heavySlots.length >= maxHeavyServers) {
          // 重型槽满时优先淘汰最久未用的空闲重型槽，避免误杀轻量 tsserver。
          const heavyVictim = heavySlots
            .filter(([, slot]) => slot.idle)
            .sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
          if (!heavyVictim) throw lspBusyError();
          await remove(heavyVictim[0], heavyVictim[1], "capacity");
          continue;
        }
      }
      if (slots.size >= maxServers) {
        const victim = [...slots]
          .filter(([, slot]) => slot.idle)
          .sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
        if (!victim) throw lspBusyError();
        await remove(victim[0], victim[1], "capacity");
        continue;
      }
      const slot = new ServerSlot(
        slotServer,
        root,
        serverRoot,
        trustedRoot,
        (reason) => {
          void remove(key, slot, reason).catch((_evictIgnored) => {
            // 槽位异步淘汰时的关闭异常由下一次请求或 manager.close 统一收口。
          });
        },
        underPressure,
        onLspConnection,
        onStderr,
        onLifecycleEvent,
      );
      slots.set(key, slot);
      // 必须在同一微任务同步进入 slot.query/queryBatch 捕获 generation，避免与紧随其后的 invalidate 产生竞态。
      return run(slot, server.id);
    }
  }

  return {
    query(request, options) {
      return dispatchSlot(request, options, (slot, serverId) =>
        slot.query(request, options?.signal, serverId, options?.onMeta),
      );
    },
    queryBatch(request, options) {
      return dispatchSlot(request, options, (slot, serverId) =>
        slot.queryBatch(request, options?.signal, serverId, options?.onMeta),
      );
    },
    invalidate(workspaceRoot, reason = "explicit") {
      const root = workspaceRoot && resolve(workspaceRoot);
      const canonical = root && trustedRootFor?.(root);
      for (const pending of pendingResolutions) {
        if (matchesTargetRoot(pending, root, canonical)) {
          pending.invalidatedReason =
            pending.invalidatedReason === "explicit" || reason === "explicit"
              ? "explicit"
              : "shell";
        }
      }
      for (const slot of slots.values()) {
        if (matchesTargetRoot(slot, root, canonical)) slot.invalidate(reason);
      }
    },
    notifyFilesChanged(paths, workspaceRoot) {
      if (!paths.length) return;
      const root = workspaceRoot && resolve(workspaceRoot);
      const canonical = root && trustedRootFor?.(root);
      let invalidated = false;
      for (const slot of slots.values()) {
        if (matchesTargetRoot(slot, root, canonical)) {
          if (slot.notifyFilesChanged(paths)) invalidated = true;
        }
      }
      for (const pending of pendingResolutions) {
        if (root && !matchesTargetRoot(pending, root, canonical)) continue;
        let hitsManifest = false;
        const hitsPending = paths.some((raw) => {
          if (!raw) return false;
          const abs = resolve(raw);
          const inRoot =
            relativeWithinWatchRoot(pending.root, abs) !== undefined ||
            (pending.trustedRoot !== undefined &&
              relativeWithinWatchRoot(pending.trustedRoot, abs) !== undefined);
          if (!inRoot) return false;
          if (isManifestPath(abs)) {
            hitsManifest = true;
            return true;
          }
          return invalidated;
        });
        if (hitsPending) {
          pending.invalidatedReason =
            hitsManifest || pending.invalidatedReason === "explicit" ? "explicit" : "shell";
        }
      }
    },
    async close() {
      stopped.abort(lspUnavailableError());
      const releases = [...slots].map(([key, slot]) => remove(key, slot, "closed"));
      // 取消错误属于原查询；close 只等待定位结束，保留槽位清理自身的失败。
      const [results] = await Promise.all([
        Promise.allSettled(releases),
        Promise.allSettled([...pendingResolutions].map((p) => p.cargoLookup)),
      ]);
      const failure = results.find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
    },
  };
}
