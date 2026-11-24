import type { Model, TraceContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { createRuntimeModel } from "./runtime-model.js";
import { restoreReadyBackgroundCompact, scheduleBackgroundCompact } from "./compact-background.js";
import { retainSessionStoreDependentCloseWork } from "./session-store-dependent-close-work.js";
import { backgroundCompactEligible } from "./compact-background-context.js";

export type BackgroundCompactIdle = { timer?: ReturnType<typeof setTimeout> };

export function cancelIdleBackgroundCompact(runtime: AgentRuntimeInternal): void {
  const idle = runtime.backgroundCompactIdle;
  if (idle?.timer) clearTimeout(idle.timer);
  runtime.backgroundCompactIdle = undefined;
}

/** 原 Runtime 的可让路维护机会；没有新队列，不等待忙碌准入或用户输入。 */
export function scheduleIdleBackgroundCompact(
  runtime: AgentRuntimeInternal,
  trace: TraceContext,
  model?: Model,
): void {
  cancelIdleBackgroundCompact(runtime);
  if (!backgroundCompactEligible(runtime) || !runtime.getSessionModelSelection()) return;
  const selectionKey = JSON.stringify(runtime.getSessionModelSelection());
  const idle: BackgroundCompactIdle = {};
  runtime.backgroundCompactIdle = idle;
  let remaining = 3;
  const current = () => runtime.backgroundCompactIdle === idle && !runtime.shuttingDown;
  const arm = (delay: number) => {
    if (!current() || remaining <= 0) return;
    idle.timer = setTimeout(() => {
      const work = check();
      retainSessionStoreDependentCloseWork(runtime, work, "backgroundCompact");
    }, delay);
    idle.timer.unref?.();
  };
  const check = async () => {
    if (!current()) return;
    remaining--;
    if (
      runtime.activeForegroundExecution ||
      runtime.runtimeCommandDrainActive ||
      runtime.activeTurn ||
      runtime.activeTurnStartReservation ||
      runtime.runtimeCommandQueue.hasPending()
    ) {
      if (current()) arm(1_000);
      return;
    }
    try {
      const selection = runtime.getSessionModelSelection();
      const selected =
        model && JSON.stringify(selection) === selectionKey
          ? model
          : createRuntimeModel(runtime, { selection });
      if (await restoreReadyBackgroundCompact(runtime, selected, trace)) return;
      if (!current() || runtime.activeForegroundExecution || runtime.activeTurn) return;
      const work = scheduleBackgroundCompact(runtime, selected, trace);
      if (!work) return;
      await work;
      // 原因：旧代码拿不到空闲票便永久错过机会；同一维护 owner 最多补检两次。
      // 五分钟沿用候选冷却，前台开始会同步取消 timer，不以超时掩盖排队同步。
      if (current() && runtime.backgroundCompact?.state === "idle") arm(5 * 60_000);
    } catch {
      runtime.logger?.warn("Idle compact preparation failed", {
        event: "compact.background.failed",
        module: "core.runtime",
        reason: "restore_or_prepare_failed",
      });
      if (current()) arm(5 * 60_000);
    }
  };
  runtime.logger?.info("Idle compact preparation scheduled", {
    event: "compact.background.scheduled",
    module: "core.runtime",
    reason: model ? "turn_completed" : "session_resumed",
  });
  arm(0);
}
