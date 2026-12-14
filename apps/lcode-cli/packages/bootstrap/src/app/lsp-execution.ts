import { isAbsolute, resolve } from "node:path";
import type { ExecutionPort, ExecutionRequest, LspInvalidationReason } from "@lcode/contracts";

// 同一执行 owner 独占写入登记；LSP 在等待旧连接退出后仍需能复核新派发的写入。
export function createLspWriteActivity() {
  const writers = new Map<string | undefined, number>();
  const keyFor = (root?: string) => (process.platform === "win32" ? root?.toLowerCase() : root);
  const hasActiveWrites = (root?: string) =>
    root === undefined ? writers.size > 0 : writers.has(undefined) || writers.has(keyFor(root));
  return {
    hasActiveWrites,
    begin(root?: string) {
      const key = keyFor(root);
      writers.set(key, (writers.get(key) ?? 0) + 1);
      return () => {
        const remaining = writers.get(key)! - 1;
        if (remaining) writers.set(key, remaining);
        else writers.delete(key);
      };
    },
  };
}

export function withLspInvalidation(
  base: ExecutionPort,
  invalidate: (reason?: LspInvalidationReason, workspaceRoot?: string) => void,
  notifyFilesChanged?: (paths: readonly string[]) => void,
  activity = createLspWriteActivity(),
): ExecutionPort {
  async function observeExit(id: string, release: (reason: LspInvalidationReason) => void) {
    let snapshot;
    try {
      snapshot = await base.waitForBackgroundTask!(id);
    } catch {
      // 观察失败不代表后台进程已退出，不能触发软重试，也不能重放已派发的命令。
      release("explicit");
      return;
    }
    release(snapshot && snapshot.status !== "running" ? "shell" : "explicit");
  }

  async function execute<T>(
    request: Pick<ExecutionRequest, "readOnly" | "workspaceRoot">,
    dispatch: () => Promise<T>,
    backgroundId?: (result: T) => string | undefined,
  ): Promise<T> {
    if (request.readOnly === true) return dispatch();
    const root =
      request.workspaceRoot && isAbsolute(request.workspaceRoot)
        ? resolve(request.workspaceRoot)
        : undefined;
    const finish = activity.begin(root);
    const release = (reason: LspInvalidationReason) => {
      finish();
      // B 结束时 A 仍可能改写依赖，只有最后一次结算才能允许软重试。
      invalidate(activity.hasActiveWrites(root) ? "explicit" : reason, root);
    };

    let id: string | undefined;
    try {
      const result = await dispatch();
      id = backgroundId?.(result);
      return result;
    } finally {
      if (id === undefined) release("shell");
      else if (!base.waitForBackgroundTask) release("explicit");
      else {
        // 转后台不是退出：保留同一份计数，不把前台取消信号传给实际退出屏障。
        void observeExit(id, release);
        invalidate("explicit", root);
      }
    }
  }

  const wrapped: Partial<ExecutionPort> = {
    run: (request, options) => execute(request, () => base.run(request, options)),
    async invalidatePaths(paths) {
      // 根因：Edit/Write 通过 onPathsMutated 触发 invalidatePaths，此前无条件全槽 invalidate 会直接杀死复用中的 LSP 进程，
      // 导致写后自动诊断必须重新冷启动。
      // 修复依据：普通源码变更经 notifyFilesChanged 走 workspace/didChangeWatchedFiles 热同步；清单变更或 Shell 写入仍整槽失效。
      if (notifyFilesChanged) notifyFilesChanged(paths);
      else invalidate("explicit");
      await base.invalidatePaths?.(paths);
    },
  };
  if (base.start)
    wrapped.start = (request, options) =>
      execute(
        request,
        () => base.start!(request, options),
        (task) => task.taskId,
      );
  if (base.runBatch)
    wrapped.runBatch = (request, options) =>
      execute(request, () => base.runBatch!(request, options));
  if (base.runBashWithBackgroundLifecycle)
    wrapped.runBashWithBackgroundLifecycle = (request, lifecycle, options) =>
      execute(
        request,
        () => base.runBashWithBackgroundLifecycle!(request, lifecycle, options),
        (result) => (result.kind === "backgrounded" ? result.task.taskId : undefined),
      );
  return new Proxy(base, {
    get(target, name: keyof ExecutionPort) {
      const method = wrapped[name] ?? target[name];
      return typeof method === "function" ? method.bind(target) : method;
    },
  });
}
