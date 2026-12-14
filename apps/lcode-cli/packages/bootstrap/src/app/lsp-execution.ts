import type { ExecutionPort, LspInvalidationReason } from "@lcode/contracts";

/**
 * Shell/Git may mutate dependencies even on failure. Promotion and actual exit are distinct boundaries.
 * 根因：此前无论 Shell 命令是否只读，均无条件触发显式 LSP invalidate，并发子代理执行纯只读 git/rg 或跑单测时会误杀共享热 LSP。
 * 修复依据：经 POSIX AST 或固定只读动作严格证明的 `readOnly: true` 执行不触发失效；其余可能写盘的 Shell 执行按 `"shell"` 软失效
 * 通知池层重建旧连接并在目标文件字节未变时允许单次冷连接重试；`invalidatePaths` 兜底路径仍保持 `"explicit"` 硬失效。
 */
export function withLspInvalidation(
  base: ExecutionPort,
  invalidate: (reason?: LspInvalidationReason) => void,
  notifyFilesChanged?: (paths: readonly string[]) => void,
): ExecutionPort {
  const invalidateShell = () => invalidate("shell");
  const invalidateExplicit = () => invalidate("explicit");
  const track = (id: string) => {
    void base.waitForBackgroundTask?.(id).then(invalidateShell, invalidateShell);
  };
  const wrapped: Partial<ExecutionPort> = {
    run: (request, options) =>
      request.readOnly === true
        ? base.run(request, options)
        : base.run(request, options).finally(invalidateShell),
    async invalidatePaths(paths) {
      // 根因：Edit/Write 通过 onPathsMutated 触发 invalidatePaths，此前无条件全槽 invalidate 会直接杀死复用中的 LSP 进程，
      // 导致写后自动诊断必须重新冷启动。
      // 修复依据：普通源码变更经 notifyFilesChanged 走 workspace/didChangeWatchedFiles 热同步；清单变更或 Shell 写入仍整槽失效。
      if (notifyFilesChanged) notifyFilesChanged(paths);
      else invalidateExplicit();
      await base.invalidatePaths?.(paths);
    },
  };
  if (base.start)
    wrapped.start = async (request, options) => {
      if (request.readOnly === true) return base.start!(request, options);
      const task = await base.start!(request, options).finally(invalidateShell);
      track(task.taskId);
      return task;
    };
  if (base.runBatch)
    wrapped.runBatch = (request, options) =>
      request.readOnly === true
        ? base.runBatch!(request, options)
        : base.runBatch!(request, options).finally(invalidateShell);
  if (base.runBashWithBackgroundLifecycle)
    wrapped.runBashWithBackgroundLifecycle = async (request, lifecycle, options) => {
      if (request.readOnly === true) {
        return base.runBashWithBackgroundLifecycle!(request, lifecycle, options);
      }
      const result = await base.runBashWithBackgroundLifecycle!(
        request,
        lifecycle,
        options,
      ).finally(invalidateShell);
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
