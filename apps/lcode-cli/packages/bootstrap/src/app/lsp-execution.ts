import type { ExecutionPort } from "@lcode/contracts";

/** Shell/Git may mutate dependencies even on failure. Promotion and actual exit are distinct boundaries. */
export function withLspInvalidation(
  base: ExecutionPort,
  invalidate: () => void,
  notifyFilesChanged?: (paths: readonly string[]) => void,
): ExecutionPort {
  const track = (id: string) => {
    void base.waitForBackgroundTask?.(id).then(invalidate, invalidate);
  };
  const wrapped: Partial<ExecutionPort> = {
    run: (request, options) => base.run(request, options).finally(invalidate),
    async invalidatePaths(paths) {
      // 根因：Edit/Write 通过 onPathsMutated 触发 invalidatePaths，此前无条件全槽 invalidate 会直接杀死复用中的 LSP 进程，
      // 导致写后自动诊断必须重新冷启动。
      // 修复依据：普通源码变更经 notifyFilesChanged 走 workspace/didChangeWatchedFiles 热同步；清单变更或 Shell 写入仍整槽失效。
      if (notifyFilesChanged) notifyFilesChanged(paths);
      else invalidate();
      await base.invalidatePaths?.(paths);
    },
  };
  if (base.start)
    wrapped.start = async (request, options) => {
      const task = await base.start!(request, options).finally(invalidate);
      track(task.taskId);
      return task;
    };
  if (base.runBatch)
    wrapped.runBatch = (request, options) => base.runBatch!(request, options).finally(invalidate);
  if (base.runBashWithBackgroundLifecycle)
    wrapped.runBashWithBackgroundLifecycle = async (request, lifecycle, options) => {
      const result = await base.runBashWithBackgroundLifecycle!(
        request,
        lifecycle,
        options,
      ).finally(invalidate);
      if (result.kind === "backgrounded") track(result.task.taskId);
      return result;
    };
  return new Proxy(base, {
    get(target, name: keyof ExecutionPort) {
      const method = wrapped[name] ?? target[name];
      return typeof method === "function" ? method.bind(target) : method;
    },
  });
}
