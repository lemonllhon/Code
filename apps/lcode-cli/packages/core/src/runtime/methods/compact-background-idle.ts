import type { Model, TraceContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { createRuntimeModel } from "./runtime-model.js";
import { restoreReadyBackgroundCompact, scheduleBackgroundCompact } from "./compact-background.js";
import { retainSessionStoreDependentCloseWork } from "./session-store-dependent-close-work.js";
import { backgroundCompactEligible } from "./compact-background-context.js";

export type BackgroundCompactIdle = { timer?: ReturnType<typeof setTimeout> };

const DEFAULT_IDLE_RETRY_DELAY_MS = 5 * 60_000;
const MAX_IDLE_RETRY_DELAY_MS = 60 * 60_000;
const IDLE_RETRY_AFTER_JITTER_MS = 5_000;

export function resolveIdleCompactRetryDelayMs(error: unknown): number {
  const retryAfterMs = readRetryAfterMsFromError(error);
  if (retryAfterMs === undefined || retryAfterMs <= 0) return DEFAULT_IDLE_RETRY_DELAY_MS;
  return Math.max(
    DEFAULT_IDLE_RETRY_DELAY_MS,
    Math.min(Math.round(retryAfterMs) + IDLE_RETRY_AFTER_JITTER_MS, MAX_IDLE_RETRY_DELAY_MS),
  );
}

function readRetryAfterMsFromError(
  error: unknown,
  seen = new WeakSet<object>(),
): number | undefined {
  if (error === null || typeof error !== "object" || seen.has(error)) return undefined;
  seen.add(error);
  const record = error as Record<string, unknown>;
  if (typeof record.retryAfterMs === "number" && Number.isFinite(record.retryAfterMs)) {
    return record.retryAfterMs;
  }
  const context = record.context;
  if (context && typeof context === "object") {
    const contextDelay = (context as Record<string, unknown>).retryAfterMs;
    if (typeof contextDelay === "number" && Number.isFinite(contextDelay)) {
      return contextDelay;
    }
  }
  return readRetryAfterMsFromError(record.cause, seen);
}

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
    } catch (error) {
      const retryDelayMs = resolveIdleCompactRetryDelayMs(error);
      runtime.logger?.warn("Idle compact preparation failed", {
        event: "compact.background.failed",
        module: "core.runtime",
        reason: "restore_or_prepare_failed",
        retryDelayMs,
      });
      // 根因：遭遇限流/route_cooling 时固定 5 分钟重试会直接在冷却窗口内白耗掉全部补检次数。
      // 修复依据：读取异常中已解析的 retryAfterMs 并夹紧到 5–60 分钟，待窗口恢复后再补检。
      if (current()) arm(retryDelayMs);
    }
  };
  runtime.logger?.info("Idle compact preparation scheduled", {
    event: "compact.background.scheduled",
    module: "core.runtime",
    reason: model ? "turn_completed" : "session_resumed",
  });
  arm(0);
}
