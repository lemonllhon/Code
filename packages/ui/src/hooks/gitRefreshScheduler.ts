/** 只合并 UI 的只读刷新意图，不保存 Git 或会话业务事实。 */
export function createGitRefreshScheduler<T>(options: {
  read: (extended: boolean) => Promise<T>;
  onStart: () => void;
  onResult: (result: T) => void;
  onError: (error: unknown) => void;
  /** 连续后台非扩展刷新之间的最小合批间隔（ms）；首次刷新与 extended=true 始终零延迟直通。 */
  minIntervalMs?: number;
}) {
  const minIntervalMs = options.minIntervalMs ?? 0;
  let disposed = false;
  let running = false;
  let pending: boolean | null = null;
  let lastFinishedAt = 0;
  let cooldownTimer: ReturnType<typeof setTimeout> | null = null;

  const clearCooldown = () => {
    if (cooldownTimer !== null) {
      clearTimeout(cooldownTimer);
      cooldownTimer = null;
    }
  };

  const scheduleDrain = () => {
    if (running || disposed || pending === null) return;
    if (pending || minIntervalMs <= 0 || lastFinishedAt === 0) {
      clearCooldown();
      void drain();
      return;
    }
    const elapsed = Date.now() - lastFinishedAt;
    if (elapsed >= minIntervalMs) {
      clearCooldown();
      void drain();
      return;
    }
    if (cooldownTimer !== null) return;
    cooldownTimer = setTimeout(() => {
      cooldownTimer = null;
      void drain();
    }, minIntervalMs - elapsed);
  };

  const drain = async () => {
    if (running || disposed) return;
    running = true;
    try {
      while (pending !== null && !disposed) {
        const extended = pending;
        pending = null;
        options.onStart();
        try {
          const result = await options.read(extended);
          // 连续文件事件不能使每次成功结果都过期；先显示快照，再补读最新状态。
          if (!disposed) options.onResult(result);
        } catch (error) {
          if (!disposed) options.onError(error);
        }
        lastFinishedAt = Date.now();
        // 根因：文件突发变更期间后台非扩展刷新首尾紧贴重跑，峰值达 32 次/分钟。
        // 修复依据：在途新到的非扩展刷新经短冷却窗口合批；extended=true 与无冷却模式仍立即续跑。
        if (pending === false && minIntervalMs > 0 && !disposed) {
          break;
        }
      }
    } finally {
      running = false;
      if (pending !== null && !disposed) {
        scheduleDrain();
      }
    }
  };

  return {
    request(extended: boolean) {
      if (disposed) return;
      pending = (pending ?? false) || extended;
      scheduleDrain();
    },
    dispose() {
      disposed = true;
      pending = null;
      clearCooldown();
    },
  };
}
