import type { LspQueryOptions, LspQueryExecutionMeta } from "@lcode/contracts";
import type { UserLspManager } from "./discovery.js";
import type { DeliveryCheck, LocalQueryOptions } from "./index.js";
import { lspChangedError } from "./cursor-position.js";
import { LspError } from "./documents.js";

interface UserPolicy {
  revision: string;
  load(): Promise<UserLspManager | undefined>;
}

interface Generation {
  revision: string;
  manager: UserLspManager;
  controller: AbortController;
}

export interface LiveUserLsp extends UserLspManager {
  refresh(): Promise<void>;
  availableFor(root: string): boolean;
}

const unavailable = () =>
  new LspError("unavailable", "LSP configuration is unavailable or changed.");

/** 只串行化授权与释放，查询仍由原管理器按工作区和服务器并发调度。 */
export function createLiveLsp(readPolicy: () => Promise<UserPolicy | undefined>): LiveUserLsp {
  let current: Generation | undefined;
  let closed = false;
  let closing: Promise<void> | undefined;
  let tail = Promise.resolve();
  const active = () => (closed || current?.controller.signal.aborted ? undefined : current);

  async function retire() {
    if (!current) return;
    current.controller.abort(unavailable());
    // 关闭失败仍由此 owner 重试，不能先丢句柄或让同配置重新获得授权。
    await current.manager.close();
    current = undefined;
  }

  async function update() {
    if (closed) return;
    const policy = await readPolicy();
    if (closed || (policy && policy.revision === active()?.revision)) return;
    await retire();
    if (!policy || closed) return;
    const manager = await policy.load();
    if (!manager) return;
    // 释放旧进程和发现离线包可能耗时。首次发布前重读，防止这期间被撤销的命令启动。
    const latest = closed ? undefined : await readPolicy();
    current = { manager, revision: policy.revision, controller: new AbortController() };
    if (!closed && latest?.revision !== policy.revision) await retire();
  }

  function refresh() {
    // 不合并正在读盘的刷新：新调用到达时，前一读可能已经取得撤销前的内容。
    tail = tail.then(update, update);
    return tail;
  }

  async function runAuthorized<T>(
    options: LspQueryOptions | undefined,
    run: (manager: UserLspManager, local: LocalQueryOptions) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      options?.signal?.throwIfAborted();
      await refresh();
      options?.signal?.throwIfAborted();
      const generation = active();
      if (!generation) throw unavailable();
      const revoked = generation.controller.signal;
      const signal = options?.signal ? AbortSignal.any([options.signal, revoked]) : revoked;
      let delivery: DeliveryCheck | undefined;
      let retained = false;
      let meta: LspQueryExecutionMeta | undefined;
      try {
        const result = await run(generation.manager, {
          ...options,
          signal,
          onDelivery: (check) => {
            delivery?.release();
            delivery = check;
          },
          onMeta: (value) => {
            meta = value;
          },
        });
        // 配置不变并不意味着语义结果仍然有效。最终读盘之后同步裁决，失败不能上报成功统计。
        signal.throwIfAborted();
        await refresh();
        signal.throwIfAborted();
        if (delivery) {
          await delivery.verifySource();
          signal.throwIfAborted();
          if (!delivery.isCurrent()) {
            if (attempt === 0 && delivery.canRetrySoft?.() && active() === generation) {
              continue;
            }
            throw lspChangedError();
          }
        }
        if (active() !== generation) throw unavailable();
        // 跨文件扫描需在全部子查询完成后再统一裁决前序文件与槽位有效性；成功交付时将租约移交调用方统一释放。
        if (delivery && options?.retainDelivery) {
          const activeDelivery = delivery;
          retained = true;
          options.retainDelivery({
            ...(activeDelivery.canonicalFilePath
              ? { canonicalFilePath: activeDelivery.canonicalFilePath }
              : {}),
            verifySource: () => activeDelivery.verifySource(),
            isCurrent: () => active() === generation && activeDelivery.isCurrent(),
            release: () => activeDelivery.release(),
          });
        }
        if (meta) options?.onMeta?.(meta);
        return result;
      } finally {
        if (!retained) delivery?.release();
      }
    }
  }

  return {
    refresh,
    availableFor(root) {
      const manager = active()?.manager;
      return manager?.availableFor?.(root) ?? Boolean(manager?.extensionsFor(root).length);
    },
    extensionsFor: (root) => active()?.manager.extensionsFor(root) ?? [],
    invalidate: (root, reason) => active()?.manager.invalidate(root, reason),
    notifyFilesChanged: (paths, root) => active()?.manager.notifyFilesChanged?.(paths, root),
    query: (request, options) =>
      runAuthorized(options, (manager, local) => manager.query(request, local)),
    queryBatch: (request, options) =>
      runAuthorized(options, (manager, local) => {
        if (!manager.queryBatch) throw unavailable();
        return manager.queryBatch(request, local);
      }),
    close() {
      closed = true;
      current?.controller.abort(unavailable());
      closing ??= tail.then(retire, retire).catch((error) => {
        closing = undefined;
        throw error;
      });
      return closing;
    },
  };
}
