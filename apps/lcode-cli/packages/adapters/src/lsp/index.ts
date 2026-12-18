import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { totalmem } from "node:os";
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
import { isHostMemoryLow } from "./host-memory.js";
import { detectWorkspaceVuePresence, isCrossLanguageVueScriptOp } from "./cross-language-vue.js";
import { resolveServerProjectRoot } from "./project-root.js";
import {
  SLOT_LIMITS,
  assertTargetFileUnchanged,
  buildBatchBaseReadRequest,
  type SlotCompletion,
} from "./slot-context.js";
import { lspBusyError, lspUnavailableError, ServerSlot, type EvictReason } from "./server-slot.js";
import { isManifestPath } from "./workspace-watcher.js";
import { relativeWithinWatchRoot } from "./workspace-watch-paths.js";

const GIB = 1024 * 1024 * 1024;
const lowMemory = () => isHostMemoryLow();
const changed = () =>
  new LspError("source_changed", "The workspace changed during navigation. Read the file again.");

// 仅在本机适配器内部移交校验能力，不能把源码、连接或闭包放入 LspResult 或遥测。
export interface DeliveryCheck {
  readonly canonicalFilePath?: string;
  verifySource(): Promise<void>;
  isCurrent(): boolean;
  canRetrySoft?(): boolean;
  release(): void;
}

export interface LocalQueryOptions extends LspQueryOptions {
  onDelivery?: (check: DeliveryCheck) => void;
}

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
  limits?: Partial<LspSlotLimits> & { hasActiveWrites?: (root: string) => boolean },
): LspManager {
  const resolvedLimits = resolveLspSlotLimits();
  const maxServers = Math.max(1, limits?.maxServers ?? resolvedLimits.maxServers);
  const maxHeavyServers = Math.max(
    1,
    Math.min(maxServers, limits?.maxHeavyServers ?? resolvedLimits.maxHeavyServers),
  );
  const slots = new Map<string, ServerSlot>();
  const auxiliary = new Map<string, InstalledLspServer>();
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
      const registry = server.auxiliary ? auxiliary : providers;
      if (registry.has(extension)) throw lspUnavailableError();
      registry.set(extension, server);
      merged[extension] = languageId;
    }
    slotServers.set(slotKey, {
      ...(existing ?? server),
      extensions: merged,
      inferredExtensions: server.inferredExtensions ?? merged,
    });
  }
  const stopped = new AbortController();
  // 解析完成后可能还要等待容量淘汰。直至同步入槽捕获代次前，失效都由同一份准入记录接收。
  type Admission = {
    root: string;
    trustedRoot: string | undefined;
    invalidatedReason: undefined | "shell" | "explicit";
    cargoLookup?: Promise<string>;
    delivering?: boolean;
  };
  const pendingResolutions = new Set<Admission>();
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

  function capacityVictim(server: InstalledLspServer) {
    const all = [...slots];
    const heavy = server.heavy ? all.filter(([, slot]) => slot.server.heavy) : [];
    // 重型槽满时不应淘汰轻量槽，即使总容量也已占满。
    const candidates =
      heavy.length >= maxHeavyServers ? heavy : slots.size >= maxServers ? all : undefined;
    if (!candidates) return;
    const victim = candidates
      .filter(([, slot]) => slot.idle)
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
    if (!victim) throw lspBusyError();
    return victim;
  }

  async function dispatchSlot<T>(
    request: LspQuery | LspBatchQuery,
    options: LocalQueryOptions | undefined,
    run: (
      slot: ServerSlot,
      serverId: string,
      onSettled: (completion: SlotCompletion) => void,
    ) => Promise<T>,
  ): Promise<T> {
    stopped.signal.throwIfAborted();
    const root = resolve(request.workspaceRoot);
    const useTailwind =
      "operation" in request &&
      request.query === "tailwind" &&
      ["hover", "diagnostics", "goToDefinition"].includes(request.operation);
    let server = (useTailwind ? auxiliary : providers).get(extname(request.filePath).toLowerCase());
    const trustedRoot = trustedRootFor?.(root);
    if (trustedRootFor && !trustedRoot)
      throw new LspError("permission_denied", "The workspace root is not trusted.");
    if (!server || !isAbsolute(request.workspaceRoot)) throw lspUnavailableError();
    const signal = options?.signal
      ? AbortSignal.any([options.signal, stopped.signal])
      : stopped.signal;
    // 根因：TS 服务未加载 @vue/typescript-plugin，跨语言引用/影响面/重命名在含 .vue 工程中会遗漏 Vue 组件。
    // 修复依据：在工作区存在 .vue 文件且已安装内置 Vue 服务时，将 TS/JS 跨文件查询路由到统一 TS+Vue 语义会话。
    const needsVueBridge =
      !useTailwind &&
      providers.has(".vue") &&
      ("operation" in request
        ? isCrossLanguageVueScriptOp(request.filePath, request.operation)
        : request.items.some((item) =>
            isCrossLanguageVueScriptOp(request.filePath, item.operation),
          ) &&
          !request.items.some(
            (item) => item.operation === "supertypes" || item.operation === "subtypes",
          ));
    if (needsVueBridge && (await detectWorkspaceVuePresence(root, signal)) === "present") {
      server = providers.get(".vue")!;
    }
    const slotKey = server.slotId ?? server.id;
    const slotServer = slotServers.get(slotKey)!;
    const pending: Admission = { root, trustedRoot, invalidatedReason: undefined };
    // 槽内执行期间由槽位处理失效与重试。结算后同步接回原登记，覆盖 Live 的异步授权复核，
    // 即使一次性槽已被释放也不能丢失通知。复核不占用槽位，撤权关闭不会等待自身。
    const enter = (slot: ServerSlot) =>
      run(slot, server.id, ({ meta, source, settledGeneration }) => {
        const deliverTo = options?.onDelivery ?? options?.retainDelivery;
        if (deliverTo) {
          const valid = slot.deliveryGuard(settledGeneration);
          const softRetry = slot.canSoftRetryDelivery(settledGeneration);
          pending.delivering = true;
          pendingResolutions.add(pending);
          const canonicalFilePath = source.root
            ? relative(source.root, fileURLToPath(source.uri)).replaceAll("\\", "/")
            : undefined;
          deliverTo({
            ...(canonicalFilePath ? { canonicalFilePath } : {}),
            verifySource: async () => {
              await slot.settleWatchVerifications(signal);
              await assertTargetFileUnchanged(
                pending,
                buildBatchBaseReadRequest(request),
                source,
                signal,
              );
            },
            isCurrent: () => !pending.invalidatedReason && valid() && !signal.aborted,
            canRetrySoft: () =>
              pending.invalidatedReason === "shell" && softRetry() && !signal.aborted,
            release: () => {
              pending.delivering = false;
              pendingResolutions.delete(pending);
            },
          });
        }
        options?.onMeta?.(meta);
      });
    pendingResolutions.add(pending);
    try {
      let retriedShell = false;
      let serverRoot: string | undefined;
      for (;;) {
        signal.throwIfAborted();
        if (pending.invalidatedReason) {
          if (
            pending.invalidatedReason !== "shell" ||
            retriedShell ||
            limits?.hasActiveWrites?.(root)
          )
            throw changed();
          pending.invalidatedReason = undefined;
          retriedShell = true;
          serverRoot = undefined;
        }
        if (trustedRootFor && trustedRootFor(root) !== trustedRoot)
          throw new LspError("permission_denied", "The workspace root changed during navigation.");
        if (!serverRoot && slotServer.projectRootMode) {
          if (
            slotServer.cargoPath &&
            [...pendingResolutions].filter((p) => p.cargoLookup).length >=
              SLOT_LIMITS.maxWaiting + 1
          )
            throw lspBusyError();
          const lookup = resolveServerProjectRoot(
            root,
            request.filePath,
            slotServer,
            signal,
            trustedRoot,
          );
          if (slotServer.cargoPath) pending.cargoLookup = lookup;
          serverRoot = await lookup;
          pending.cargoLookup = undefined;
          continue;
        }
        serverRoot ??= root;
        const key = JSON.stringify([
          request.workspaceIdentity?.trim() || root,
          root,
          serverRoot,
          request.remoteSessionId,
          slotKey,
        ]);
        // 目录联接改向后逻辑键可能不变，但旧槽仍绑定原规范根，不能修改或复用它的授权。
        const stale =
          trustedRoot &&
          [...slots].find(
            ([, slot]) => !relative(root, slot.root) && slot.trustedRoot !== trustedRoot,
          );
        const current = slots.get(key);
        if (stale) await remove(stale[0], stale[1], "invalidated");
        else if (current?.stoppedAccepting) await remove(key, current);
        else if (current) return enter(current);
        else {
          const victim = capacityVictim(slotServer);
          if (!victim) {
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
              limits?.hasActiveWrites,
            );
            slots.set(key, slot);
            // 必须在同一微任务同步进入 slot.query/queryBatch 捕获 generation，避免与紧随其后的 invalidate 产生竞态。
            return enter(slot);
          }
          await remove(victim[0], victim[1], "capacity");
        }
        // 等待释放时旧监视器已经停止，外部新增清单不会通知管理器。入槽前必须从磁盘重算根和键。
        serverRoot = undefined;
      }
    } finally {
      if (!pending.delivering) pendingResolutions.delete(pending);
    }
  }

  return {
    query(request, options) {
      return dispatchSlot(request, options, (slot, serverId, onSettled) =>
        slot.query(request, options?.signal, serverId, onSettled),
      );
    },
    queryBatch(request, options) {
      return dispatchSlot(request, options, (slot, serverId, onSettled) =>
        slot.queryBatch(request, options?.signal, serverId, onSettled),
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
        let hitsPending = false;
        for (const raw of paths) {
          if (!raw) continue;
          const abs = resolve(raw);
          const inRoot =
            relativeWithinWatchRoot(pending.root, abs) !== undefined ||
            (pending.trustedRoot !== undefined &&
              relativeWithinWatchRoot(pending.trustedRoot, abs) !== undefined);
          if (!inRoot) continue;
          if (isManifestPath(abs)) {
            hitsManifest = true;
            hitsPending = true;
            break;
          }
          hitsPending = pending.delivering || invalidated;
        }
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
