import type { DynamicWorkflowRunWaitOptions } from "@lcode/contracts";
import { settleOrAbort } from "./dynamic-workflow-run-observation.js";
import type { WorkflowEscalationRegistry } from "./workflow-escalation-registry.js";

/** 等问题的主轮和回答问题的主轮是同一轮。挂起时必须把执行权交还主模型，后台追踪不提前返回。 */
export async function waitForWorkflowOutcome(
  runId: string,
  settlement: Promise<unknown>,
  escalations: WorkflowEscalationRegistry,
  options?: DynamicWorkflowRunWaitOptions,
): Promise<void> {
  const signal = options?.signal;
  if (!options?.returnOnQuestion) return settleOrAbort(settlement, signal);
  if (signal?.aborted || escalations.pendingFor(runId).length) return;
  const question = Promise.withResolvers<void>();
  const unsubscribe = escalations.subscribe(runId, () => {
    // 登记后若事件写入失败会在同一同步调用内撤回问题，不能让主轮把撤回误读成任务失败。
    queueMicrotask(() => {
      if (escalations.pendingFor(runId).length) question.resolve();
    });
  });
  try {
    await settleOrAbort(Promise.race([settlement, question.promise]), signal);
  } finally {
    unsubscribe();
  }
}
