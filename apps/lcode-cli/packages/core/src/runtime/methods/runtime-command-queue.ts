import { traceContextToLogContext } from "../deps.js";
import type {
  RuntimeCommand,
  RuntimeCommandId,
  TaskNotificationRuntimeCommand,
} from "../command-queue.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type {
  AcquireForegroundPromotionLeaseResult,
  ForegroundPromotionLeaseMode,
} from "../types.js";
import { runRuntimeCommand, runTaskNotificationBatch } from "./runtime-command-execution.js";
import { collectHeldWaveNotificationIds } from "./background-wave-coalescer.js";
export {
  finishForegroundExecution,
  stopActiveForegroundExecution,
  getActiveForegroundExecutionId,
  isForegroundExecutionIdleForPromotion,
} from "./runtime-foreground-execution.js";

export function enqueueRuntimeCommand(this: AgentRuntimeInternal, command: RuntimeCommand): void {
  this.runtimeCommandQueue.enqueue(command);
  if (command.mode === "task-notification") {
    this.logger?.info?.("Background task notification enqueued into runtime command queue", {
      ...traceContextToLogContext(command.traceContext),
      commandId: command.id,
      event: "background_task.notification.runtime_enqueued",
      module: "core.runtime",
      queueSize: this.runtimeCommandQueue.size(),
    });
  }
  void this.drainRuntimeCommandQueue();
}

export async function drainRuntimeCommandQueue(this: AgentRuntimeInternal): Promise<void> {
  if (this.runtimeCommandDrainActive) return;

  this.runtimeCommandDrainActive = true;
  const deferred = new Set<RuntimeCommandId>();
  try {
    let commands: readonly RuntimeCommand[];
    // 将同批后台通知合并到一个模型轮，避免每条通知都单独发起请求。
    while ((commands = dequeueNextRunnableBatch.call(this, deferred)).length > 0) {
      const firstCommand = commands[0];
      if (!firstCommand) continue;
      if (firstCommand.mode === "task-notification") {
        const notificationCommands = commands.filter(
          (command): command is TaskNotificationRuntimeCommand =>
            command.mode === "task-notification",
        );
        if (notificationCommands.length !== commands.length) {
          throw new Error("Runtime command queue returned a mixed task-notification batch");
        }
        const failed = await runTaskNotificationBatch.call(this, notificationCommands);
        if (failed?.length) {
          // 原位恢复，Stop 和分支清理仍能看到命令；本次 drain 不反复选取失败项。
          this.runtimeCommandQueue.restoreFront(failed);
          for (const command of failed) deferred.add(command.id);
        }
        continue;
      }
      if (commands.length !== 1) {
        throw new Error(`Runtime command queue returned an unsupported ${firstCommand.mode} batch`);
      }
      await runRuntimeCommand.call(this, firstCommand);
    }
  } finally {
    this.runtimeCommandDrainActive = false;
  }

  if (
    !deferred.size &&
    this.runtimeCommandQueue.hasPending() &&
    this.foregroundPromotionLease === undefined &&
    collectHeldWaveNotificationIds(this, deferred).size < this.runtimeCommandQueue.size()
  ) {
    await this.drainRuntimeCommandQueue();
  }
}

function dequeueNextRunnableBatch(
  this: AgentRuntimeInternal,
  deferred: ReadonlySet<RuntimeCommandId>,
): readonly RuntimeCommand[] {
  const lease = this.foregroundPromotionLease;
  if (!lease) {
    const heldWaveIds = collectHeldWaveNotificationIds(this, deferred);
    if (heldWaveIds.size === 0) return this.runtimeCommandQueue.dequeueNextBatch(deferred);
    const combinedDeferred = new Set<RuntimeCommandId>(deferred);
    for (const id of heldWaveIds) combinedDeferred.add(id);
    return this.runtimeCommandQueue.dequeueNextBatch(combinedDeferred);
  }

  const promotedCommand = this.runtimeCommandQueue
    .snapshot()
    .find((command) => runtimeCommandInputId(command) === lease.promotedInputId);
  if (!promotedCommand) return Object.freeze([]);
  const removedPromotedCommand = this.runtimeCommandQueue.removeById(promotedCommand.id);
  if (!removedPromotedCommand) return Object.freeze([]);

  // sendQueuedNow 过去在 Stop A 与 promoted command 入队之间没有 Core
  // 调度所有权，notification B 会抢先出队。匹配 command 出队与 lease 消费必须同一同步步。
  this.foregroundPromotionLease = undefined;
  return Object.freeze([removedPromotedCommand]);
}

function runtimeCommandInputId(command: RuntimeCommand): string | undefined {
  if (
    command.mode === "prompt" ||
    command.mode === "target-continuation" ||
    command.mode === "target-continuation-loop"
  ) {
    return command.options?.inputId;
  }
  return undefined;
}

export function hasActiveOrQueuedTurnWork(this: AgentRuntimeInternal): boolean {
  return (
    this.foregroundPromotionLease !== undefined ||
    this.activeForegroundExecution !== undefined ||
    this.runtimeCommandDrainActive ||
    this.runtimeCommandQueue.hasPending() ||
    this.activeTurn !== undefined ||
    this.activeTurnStartReservation !== undefined
  );
}

export function acquireForegroundPromotionLease(
  this: AgentRuntimeInternal,
  options: {
    leaseId: string;
    mode: ForegroundPromotionLeaseMode;
    promotedInputId: string;
  },
): AcquireForegroundPromotionLeaseResult {
  const existing = this.foregroundPromotionLease;
  if (existing) {
    return existing.leaseId === options.leaseId
      ? { kind: "acquired", leaseId: existing.leaseId }
      : { kind: "conflict", leaseId: existing.leaseId };
  }
  if (
    options.mode === "idle-only" &&
    (this.activeForegroundExecution !== undefined ||
      this.runtimeCommandDrainActive ||
      this.runtimeCommandQueue.hasPending() ||
      this.activeTurn !== undefined ||
      this.activeTurnStartReservation !== undefined)
  ) {
    return { kind: "busy" };
  }
  this.foregroundPromotionLease = {
    leaseId: options.leaseId,
    promotedInputId: options.promotedInputId,
  };
  return { kind: "acquired", leaseId: options.leaseId };
}

export function releaseForegroundPromotionLease(
  this: AgentRuntimeInternal,
  leaseId: string,
): boolean {
  if (this.foregroundPromotionLease?.leaseId !== leaseId) return false;
  this.foregroundPromotionLease = undefined;
  // 启动前失败时 B 可能已在 lease 后等待；释放必须主动恢复 drain，不能等下一条 enqueue。
  void this.drainRuntimeCommandQueue();
  return true;
}
