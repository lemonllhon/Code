import {
  CoreErrorType,
  createCoreError,
  createRootTraceContext,
  traceContextToLogContext,
} from "@lcode/contracts";
import type { ToolSchedule } from "../scheduler.js";
import type { ExecutableToolCall, ToolBatchEvent, ToolExecutionResult } from "../types.js";
import { createErrorResult } from "./errors.js";
import { emitToolCallError } from "./events.js";
// import { emitSkippedToolError } from "./events.js";
import type { ToolBatchExecuteOptions, ToolExecuteOptions, ToolExecutorDeps } from "./types.js";

// const TOOL_SKIPPED_AFTER_BLOCKING_FAILURE =
//   "Tool skipped because a previous tool call in the scheduled sequence failed.";
const TOOL_CANCELLED_AFTER_TURN_STOP =
  "Tool cancelled because a previous tool result requested a turn stop.";

type ExecuteToolCall = (
  toolCall: ExecutableToolCall,
  options?: ToolExecuteOptions,
) => Promise<ToolExecutionResult>;

export async function executeToolBatch(
  deps: ToolExecutorDeps,
  executeOne: ExecuteToolCall,
  toolCalls: ExecutableToolCall[],
  options?: ToolBatchExecuteOptions,
): Promise<ToolExecutionResult[]> {
  // 修复整批等待最慢项：所有入口在权限后领取同一 executor 许可，空槽可立即补位。
  return Promise.all(
    toolCalls.map((tc) =>
      executeOne(tc, {
        ...options,
        maxConcurrency: Math.min(
          options?.maxConcurrency ?? deps.maxConcurrency,
          deps.maxConcurrency,
        ),
      }),
    ),
  );
}

export async function* executeToolSchedule(
  deps: ToolExecutorDeps,
  executeOne: ExecuteToolCall,
  toolCalls: ExecutableToolCall[],
  schedule: ToolSchedule,
  options?: ToolBatchExecuteOptions,
): AsyncGenerator<ToolBatchEvent, ToolExecutionResult[], void> {
  const toolMap = new Map(toolCalls.map((tc) => [tc.id, tc]));
  const maxConcurrency = Math.min(
    options?.maxConcurrency ?? deps.maxConcurrency,
    schedule.maxConcurrency ?? deps.maxConcurrency,
    deps.maxConcurrency,
  );
  const batchTurnId = options?.traceContext?.turnId ?? deps.turnId;

  const groupIndexById = new Map<string, number>();
  const waveIdByGroup = new Map<number, string | undefined>();
  const groupToolIds = new Map<number, string[]>();
  for (let groupIndex = 0; groupIndex < schedule.parallelGroups.length; groupIndex++) {
    const group = schedule.parallelGroups[groupIndex]!.filter((id) => toolMap.has(id));
    if (group.length === 0) continue;
    groupToolIds.set(groupIndex, group);
    // 同一并发调度组共享稳定的波次标识，用于后台汇聚通知与 V4 UI 多子代理波次折叠。
    const firstToolCallId = group[0];
    waveIdByGroup.set(
      groupIndex,
      options?.toolBatchWaveId ??
        (firstToolCallId ? `wave:${batchTurnId ?? "batch"}:${firstToolCallId}` : undefined),
    );
    for (const id of group) groupIndexById.set(id, groupIndex);
  }

  const orderedIds = (
    schedule.executionOrder.length > 0 ? schedule.executionOrder : schedule.parallelGroups.flat()
  ).filter((id) => toolMap.has(id));
  const orderedIdSet = new Set(orderedIds);
  const itemsById = new Map(schedule.items.map((item) => [item.toolCallId as string, item]));
  const hasExplicitEffectiveDeps =
    orderedIds.length > 0 &&
    orderedIds.every((id) => Array.isArray(itemsById.get(id)?.effectiveDependencies));

  // 根因：旧实现按 parallelGroups 逐组 await executeBatch，阶段 0 中任一慢工具会阻塞阶段 1
  // 中与之无关的就绪工具（阶段间队头阻塞）。
  // 修复依据：以 DAG 入度就绪队列驱动执行，任意工具前驱完成后立即向唯一 ToolExecutionPermits
  // 申领槽位补位；若调用方传入无 effectiveDependencies 的手工 schedule，则回退为组间串行边。
  const remainingDeps = new Map<string, Set<string>>();
  const dependents = new Map<string, string[]>();
  for (const id of orderedIds) {
    remainingDeps.set(id, new Set());
    dependents.set(id, []);
  }
  if (hasExplicitEffectiveDeps) {
    for (const id of orderedIds) {
      const depsForItem = itemsById.get(id)!.effectiveDependencies;
      for (const dep of depsForItem) {
        if (!orderedIdSet.has(dep) || dep === id) continue;
        remainingDeps.get(id)!.add(dep);
        dependents.get(dep)!.push(id);
      }
    }
  } else {
    let previousGroup: string[] = [];
    for (const group of groupToolIds.values()) {
      for (const id of group) {
        for (const prev of previousGroup) {
          remainingDeps.get(id)!.add(prev);
          dependents.get(prev)!.push(id);
        }
      }
      previousGroup = group;
    }
  }

  const resultsById = new Map<string, ToolExecutionResult>();
  const startedIds = new Set<string>();
  const startedGroups = new Set<number>();
  const groupRemaining = new Map<number, number>(
    Array.from(groupToolIds.entries(), ([groupIndex, ids]) => [groupIndex, ids.length]),
  );
  const inFlight = new Map<string, Promise<{ id: string; result: ToolExecutionResult }>>();
  const pendingEvents: ToolBatchEvent[] = [];
  let shouldStopTurn = false;

  const launchReady = () => {
    if (shouldStopTurn) return;
    for (const id of orderedIds) {
      if (startedIds.has(id)) continue;
      if (remainingDeps.get(id)!.size > 0) continue;
      const toolCall = toolMap.get(id);
      if (!toolCall) continue;
      startedIds.add(id);
      const groupIndex = groupIndexById.get(id) ?? 0;
      if (!startedGroups.has(groupIndex)) {
        startedGroups.add(groupIndex);
        pendingEvents.push({
          type: "batch_start",
          parallelGroupIndex: groupIndex,
          toolCallIds: groupToolIds.get(groupIndex) ?? [id],
        });
      }
      const toolBatchWaveId = waveIdByGroup.get(groupIndex);
      const promise = executeOne(toolCall, {
        ...options,
        ...(toolBatchWaveId ? { toolBatchWaveId } : {}),
        automationTurn: options?.automationTurn,
        signal: options?.signal,
        traceContext: options?.traceContext,
        subagentModelOverride: options?.subagentModelOverride,
        orchestration: options?.orchestration,
        model: options?.model,
        maxConcurrency,
      }).then((result) => ({ id, result }));
      inFlight.set(id, promise);
    }
  };

  launchReady();

  while (inFlight.size > 0) {
    while (pendingEvents.length > 0) yield pendingEvents.shift()!;
    const settled = await Promise.race(inFlight.values());
    inFlight.delete(settled.id);
    resultsById.set(settled.id, settled.result);

    if (settled.result.turnControl?.stopTurnAfterResult === true) {
      shouldStopTurn = true;
    }

    const groupIndex = groupIndexById.get(settled.id);
    if (groupIndex !== undefined) {
      const nextRemaining = (groupRemaining.get(groupIndex) ?? 1) - 1;
      groupRemaining.set(groupIndex, nextRemaining);
      if (nextRemaining === 0) {
        const ids = groupToolIds.get(groupIndex) ?? [settled.id];
        pendingEvents.push({
          type: "batch_complete",
          parallelGroupIndex: groupIndex,
          results: ids
            .map((id) => resultsById.get(id))
            .filter((result): result is ToolExecutionResult => result !== undefined),
        });
      }
    }

    if (!shouldStopTurn) {
      for (const dependentId of dependents.get(settled.id) ?? []) {
        remainingDeps.get(dependentId)?.delete(settled.id);
      }
      launchReady();
    }
  }

  while (pendingEvents.length > 0) yield pendingEvents.shift()!;

  if (shouldStopTurn) {
    const eventTraceContext =
      options?.traceContext ??
      deps.traceContext ??
      createRootTraceContext({ sessionId: deps.sessionId, turnId: deps.turnId });
    const turnId = eventTraceContext.turnId ?? deps.turnId;

    for (const id of orderedIds) {
      if (resultsById.has(id)) continue;
      const toolCall = toolMap.get(id);
      if (!toolCall) continue;
      const result = createErrorResult(
        toolCall,
        createCoreError(CoreErrorType.ToolCancelled, TOOL_CANCELLED_AFTER_TURN_STOP, {
          context: { toolCallId: toolCall.id, toolName: toolCall.name },
          recoverable: true,
        }),
      );
      resultsById.set(id, result);
      await emitToolCallError(deps, result.toolCallId, eventTraceContext, turnId, result.error);
      deps.logger?.warn("Tool call cancelled after turn stop", {
        ...traceContextToLogContext(eventTraceContext),
        event: "tool.call.cancelled_after_turn_stop",
        module: "core.tool.executor",
        status: "cancelled",
        toolCallId: result.toolCallId,
        toolName: result.toolName,
      });
    }
  }

  // 拓扑执行顺序可能不同于模型声明顺序；回灌 history 时仍必须按声明闭合结果。
  return toolCalls.flatMap((tool) => {
    const result = resultsById.get(tool.id);
    return result ? [result] : [];
  });
}
