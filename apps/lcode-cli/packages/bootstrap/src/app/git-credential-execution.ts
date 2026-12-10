import type {
  ExecutionPort,
  ExecutionRequest,
  BackgroundExecutionSnapshot,
} from "@lcode/contracts";
import { createGitCredentialHelper, type GitCredentialResolver } from "@lcode/provider-node/git";
export type { GitCredentialResolver } from "@lcode/provider-node/git";

/** 仅适配原执行端口；每条命令独占 helper，生命周期跟随真实进程而非整个 Agent。 */
export function createGitCredentialExecutionPort(
  base: ExecutionPort,
  resolve: GitCredentialResolver,
  processEnv: NodeJS.ProcessEnv = process.env,
): ExecutionPort {
  type Helper = ReturnType<typeof createGitCredentialHelper>;
  const helpers = new Set<Helper>();
  const background = new Map<string, Helper>();
  let closing = false,
    closePromise: Promise<void> | undefined;
  const create = () => {
    if (closing) throw new Error("Git authentication execution port is closing");
    const helper = createGitCredentialHelper(resolve);
    helpers.add(helper);
    return helper;
  };
  const release = async (helper: Helper) => {
    try {
      await helper.close();
    } finally {
      helpers.delete(helper);
    }
  };
  const prepare = async (request: ExecutionRequest, helper: Helper) => {
    if (closing) throw new Error("Git authentication execution port is closing");
    const source: NodeJS.ProcessEnv = request.env?.base === "empty" ? {} : { ...processEnv };
    for (const key of request.env?.unset ?? []) delete source[key];
    Object.assign(source, request.env?.set);
    const enforced = await helper.environment(source);
    const additions = Object.fromEntries(
      Object.entries(enforced).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    if (closing) throw new Error("Git authentication execution port is closing");
    return {
      ...request,
      env: {
        ...request.env,
        set: { ...request.env?.set, ...additions },
        unset: [
          ...(request.env?.unset?.filter((k) => !(k in additions)) ?? []),
          ...Object.keys(enforced).filter((k) => enforced[k] === undefined),
        ],
      },
    };
  };
  const settleBackground = async (
    id: string,
    snapshot: BackgroundExecutionSnapshot | undefined,
  ) => {
    // 原执行器会先标 cancelled 再中止进程；只有实际结果才能证明该命令不再使用认证通道。
    if (!snapshot?.result) return;
    const helper = background.get(id);
    if (!helper) return;
    await release(helper);
    if (background.get(id) === helper) background.delete(id);
  };
  const track = (id: string, helper: Helper) => {
    background.set(id, helper);
    // 中文依据：转后台不是结束；按原执行器的完成证明结算认证，不用超时猜测，也不依赖用户轮询。
    if (base.waitForBackgroundTask)
      void base
        .waitForBackgroundTask(id)
        .then(
          (snapshot) => settleBackground(id, snapshot),
          () => {},
        )
        .catch(() => {});
  };
  const port: ExecutionPort = {
    async run(request, options) {
      options?.signal?.throwIfAborted();
      const helper = create();
      try {
        const next = await prepare(request, helper);
        options?.signal?.throwIfAborted();
        const result = await base.run(next, options);
        await release(helper);
        return result;
      } catch (error) {
        await release(helper).catch(() => {});
        throw error;
      }
    },
    close() {
      if (closePromise) return closePromise;
      closing = true;
      return (closePromise = (async () => {
        let baseFailure: { error: unknown } | undefined;
        try {
          await base.close?.();
        } catch (error) {
          baseFailure = { error };
        }
        // 先等原执行器关闭进程；结算失败也不能遗留其它通道，原关闭异常仍保留。
        const results = await Promise.allSettled([...helpers].map(release));
        background.clear();
        if (baseFailure) throw baseFailure.error;
        const failure = results.find((result) => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      })());
    },
  };
  if (base.start)
    port.start = async (request, options) => {
      options?.signal?.throwIfAborted();
      const helper = create();
      try {
        const next = await prepare(request, helper);
        options?.signal?.throwIfAborted();
        const task = await base.start!(next, options);
        track(task.taskId, helper);
        return task;
      } catch (error) {
        await release(helper).catch(() => {});
        throw error;
      }
    };
  if (base.runBashWithBackgroundLifecycle)
    port.runBashWithBackgroundLifecycle = async (request, lifecycle, options) => {
      options?.signal?.throwIfAborted();
      const helper = create();
      try {
        const next = await prepare(request, helper);
        options?.signal?.throwIfAborted();
        const result = await base.runBashWithBackgroundLifecycle!(next, lifecycle, options);
        if (result.kind === "backgrounded") track(result.task.taskId, helper);
        else await release(helper);
        return result;
      } catch (error) {
        await release(helper).catch(() => {});
        throw error;
      }
    };
  if (base.getBackgroundTask)
    port.getBackgroundTask = async (id) => {
      const snapshot = await base.getBackgroundTask!(id);
      await settleBackground(id, snapshot);
      return snapshot;
    };
  if (base.waitForBackgroundTask)
    port.waitForBackgroundTask = async (id, options) => {
      const snapshot = await base.waitForBackgroundTask!(id, options);
      await settleBackground(id, snapshot);
      return snapshot;
    };
  if (base.readBackgroundBashOutput)
    port.readBackgroundBashOutput = (id, session) => base.readBackgroundBashOutput!(id, session);
  if (base.cancelBackgroundTask)
    port.cancelBackgroundTask = async (id) => {
      const snapshot = await base.cancelBackgroundTask!(id);
      await settleBackground(id, snapshot);
      return snapshot;
    };
  if (base.invalidatePaths) port.invalidatePaths = (paths) => base.invalidatePaths!(paths);
  if (base.runBatch)
    port.runBatch = async (request, options) => {
      options?.signal?.throwIfAborted();
      const helper = create();
      try {
        const probe = await prepare(
          { command: { mode: "shell", command: "" }, cwd: request.cwd, env: request.env },
          helper,
        );
        options?.signal?.throwIfAborted();
        const result = await base.runBatch!({ ...request, env: probe.env }, options);
        await release(helper);
        return result;
      } catch (error) {
        await release(helper).catch(() => {});
        throw error;
      }
    };
  if (base.extractOutline)
    port.extractOutline = (request, options) => base.extractOutline!(request, options);
  if (base.searchSymbols)
    port.searchSymbols = (request, options) => base.searchSymbols!(request, options);
  if (base.vfsGlob) port.vfsGlob = (request, options) => base.vfsGlob!(request, options);
  if (base.vfsGrep) port.vfsGrep = (request, options) => base.vfsGrep!(request, options);
  if (base.getDaemonStats) port.getDaemonStats = (options) => base.getDaemonStats!(options);
  return port;
}
