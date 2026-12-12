import type { ExecutionPort } from "@lcode/contracts";

/** Shell/Git may mutate dependencies even on failure. Promotion and actual exit are distinct boundaries. */
export function withLspInvalidation(base: ExecutionPort, invalidate: () => void): ExecutionPort {
  const track = (id: string) => {
    void base.waitForBackgroundTask?.(id).then(invalidate, invalidate);
  };
  const wrapped: Partial<ExecutionPort> = {
    run: (request, options) => base.run(request, options).finally(invalidate),
    async invalidatePaths(paths) {
      invalidate();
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
