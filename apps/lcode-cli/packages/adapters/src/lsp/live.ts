import type { UserLspManager } from "./discovery.js";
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

  return {
    refresh,
    availableFor(root) {
      const manager = active()?.manager;
      return manager?.availableFor?.(root) ?? Boolean(manager?.extensionsFor(root).length);
    },
    extensionsFor: (root) => active()?.manager.extensionsFor(root) ?? [],
    invalidate: (root, reason) => active()?.manager.invalidate(root, reason),
    notifyFilesChanged: (paths, root) => active()?.manager.notifyFilesChanged?.(paths, root),
    async query(request, options) {
      options?.signal?.throwIfAborted();
      await refresh();
      options?.signal?.throwIfAborted();
      const generation = active();
      if (!generation) throw unavailable();
      const revoked = generation.controller.signal;
      const signal = options?.signal ? AbortSignal.any([options.signal, revoked]) : revoked;
      const result = await generation.manager.query(request, { ...options, signal });
      // 文件可能在服务器运行期间被改写；即使无人触发下一轮也不能交付已撤销的结果。
      signal.throwIfAborted();
      await refresh();
      signal.throwIfAborted();
      if (active() !== generation) throw unavailable();
      return result;
    },
    async queryBatch(request, options) {
      options?.signal?.throwIfAborted();
      await refresh();
      options?.signal?.throwIfAborted();
      const generation = active();
      if (!generation) throw unavailable();
      const revoked = generation.controller.signal;
      const signal = options?.signal ? AbortSignal.any([options.signal, revoked]) : revoked;
      const runBatch = generation.manager.queryBatch;
      if (!runBatch) throw unavailable();
      const result = await runBatch(request, { ...options, signal });
      // 与单查保持同一撤销一致性：批量执行期间授权变化时绝不交付已撤销结果。
      signal.throwIfAborted();
      await refresh();
      signal.throwIfAborted();
      if (active() !== generation) throw unavailable();
      return result;
    },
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
