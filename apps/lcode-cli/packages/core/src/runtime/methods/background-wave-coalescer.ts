import { isTerminalRuntimeTask } from "../../runtime-task/registry.js";
import type { RuntimeCommandId, TaskNotificationRuntimeCommand } from "../command-queue.js";
import type { AgentRuntimeInternal } from "../internal.js";

export const DEFAULT_SUBAGENT_WAVE_COALESCE_MAX_WAIT_MS = 3_000;

interface BackgroundWaveHoldState {
  readonly timers: Map<string, ReturnType<typeof setTimeout>>;
  readonly releasedWaves: Set<string>;
  unsubscribeSettled?: () => void;
}

const waveHoldStates = new WeakMap<AgentRuntimeInternal, BackgroundWaveHoldState>();

function getOrCreateWaveHoldState(runtime: AgentRuntimeInternal): BackgroundWaveHoldState {
  let state = waveHoldStates.get(runtime);
  if (!state) {
    state = {
      timers: new Map(),
      releasedWaves: new Set(),
    };
    waveHoldStates.set(runtime, state);
  }
  if (!state.unsubscribeSettled && runtime.runtimeTaskRegistry.subscribeTaskSettled) {
    state.unsubscribeSettled = runtime.runtimeTaskRegistry.subscribeTaskSettled((task) => {
      // 仅在 task 被移除（无后续通知入队）或异常终态时主动探测是否可释放同波次暂缓通知；
      // 正常 completed 任务在通知真正入队前仍通过 notified!==true 保持门禁，避免提前拆批。
      if (task === undefined || task.status !== "completed") {
        if (state && state.timers.size > 0 && !runtime.shuttingDown) {
          void runtime.drainRuntimeCommandQueue();
        }
      }
    });
  }
  return state;
}

function waveKey(branchGeneration: number, waveId: string): string {
  return `${branchGeneration}:${waveId}`;
}

function resolveWaveCoalesceMaxWaitMs(runtime: AgentRuntimeInternal): number {
  const configured = runtime.config.subagents?.waveCoalesceMaxWaitMs;
  if (configured === undefined) return DEFAULT_SUBAGENT_WAVE_COALESCE_MAX_WAIT_MS;
  if (!Number.isFinite(configured) || configured <= 0) return 0;
  return Math.trunc(configured);
}

function hasPendingBackgroundSiblingInWave(
  runtime: AgentRuntimeInternal,
  branchGeneration: number,
  waveId: string,
  queuedTaskIds: ReadonlySet<string>,
): boolean {
  for (const task of Object.values(runtime.runtimeTaskRegistry.all())) {
    if (task.type !== "local_agent" || task.isBackgrounded !== true) continue;
    if (task.waveId !== waveId) continue;
    if (task.branchGeneration !== undefined && task.branchGeneration !== branchGeneration) {
      continue;
    }
    if (!isTerminalRuntimeTask(task)) return true;
    // 终态已提交但尚未把通知写入队列（例如正在 await failover release），仍视为本波次待入队兄弟，
    // 防止提前唤醒拆散同波次合并批次。
    if (task.status === "completed" && task.notified !== true && !queuedTaskIds.has(task.taskId)) {
      return true;
    }
  }
  return false;
}

function clearWaveTimer(state: BackgroundWaveHoldState, key: string): void {
  const timer = state.timers.get(key);
  if (timer) {
    clearTimeout(timer);
    state.timers.delete(key);
  }
}

/**
 * 计算当前轮次出队时应暂缓的后台子代理通知 ID。
 *
 * 唯一状态仍在 runtimeCommandQueue 与 runtimeTaskRegistry：
 * - 单后台任务或波次最后一个任务无运行中兄弟 -> 零延迟立即出队；
 * - 同波次出现 failed/stopped (immediateWake) -> 立即释放整波次；
 * - 仍有运行中兄弟 -> 暂缓同波次已完成通知并挂载带 unref 的防长尾定时器；
 * - 绝不阻塞用户 prompt / subagent-message / control-only-turn 等其他命令。
 */
export function collectHeldWaveNotificationIds(
  runtime: AgentRuntimeInternal,
  alreadyDeferred: ReadonlySet<RuntimeCommandId>,
): Set<RuntimeCommandId> {
  const held = new Set<RuntimeCommandId>();
  if (runtime.shuttingDown) {
    disposeBackgroundWaveCoalescer(runtime);
    return held;
  }
  const maxWaitMs = resolveWaveCoalesceMaxWaitMs(runtime);
  if (maxWaitMs <= 0) return held;

  const snapshot = runtime.runtimeCommandQueue.snapshot();
  const notifications = snapshot.filter(
    (command): command is TaskNotificationRuntimeCommand =>
      command.mode === "task-notification" &&
      !alreadyDeferred.has(command.id) &&
      command.waveId !== undefined &&
      command.branchGeneration === runtime.branchGeneration,
  );
  if (notifications.length === 0) return held;

  const state = getOrCreateWaveHoldState(runtime);
  const queuedTaskIds = new Set<string>();
  const notificationsByWave = new Map<string, TaskNotificationRuntimeCommand[]>();
  for (const command of notifications) {
    if (command.taskId) queuedTaskIds.add(command.taskId);
    const key = waveKey(command.branchGeneration, command.waveId!);
    const list = notificationsByWave.get(key) ?? [];
    list.push(command);
    notificationsByWave.set(key, list);
  }

  for (const [key, waveCommands] of notificationsByWave) {
    const first = waveCommands[0]!;
    const hasImmediate = waveCommands.some((command) => command.immediateWake === true);
    if (hasImmediate) {
      state.releasedWaves.add(key);
      clearWaveTimer(state, key);
      continue;
    }
    if (state.releasedWaves.has(key)) {
      clearWaveTimer(state, key);
      continue;
    }
    const stillWaiting = hasPendingBackgroundSiblingInWave(
      runtime,
      first.branchGeneration,
      first.waveId!,
      queuedTaskIds,
    );
    if (!stillWaiting) {
      clearWaveTimer(state, key);
      continue;
    }
    for (const command of waveCommands) {
      held.add(command.id);
    }
    if (!state.timers.has(key)) {
      const timer = setTimeout(() => {
        state.timers.delete(key);
        state.releasedWaves.add(key);
        if (!runtime.shuttingDown) {
          void runtime.drainRuntimeCommandQueue();
        }
      }, maxWaitMs);
      if (typeof timer === "object" && timer !== null && "unref" in timer) timer.unref();
      state.timers.set(key, timer);
    }
  }

  return held;
}

export function disposeBackgroundWaveCoalescer(runtime: AgentRuntimeInternal): void {
  const state = waveHoldStates.get(runtime);
  if (!state) return;
  for (const timer of state.timers.values()) {
    clearTimeout(timer);
  }
  state.timers.clear();
  state.releasedWaves.clear();
  state.unsubscribeSettled?.();
  state.unsubscribeSettled = undefined;
  waveHoldStates.delete(runtime);
}
