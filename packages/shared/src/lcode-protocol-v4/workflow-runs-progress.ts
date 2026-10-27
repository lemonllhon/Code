import type { WorkflowRunNode } from "./workflow-runs.js";

/** 节点事件 → 相位。显式词汇表保持原归约规则，不通过事件名称切片推断。 */
export const NODE_EVENT_PHASE: Readonly<Record<string, WorkflowRunNode["phase"]>> = {
  "node-queued": "queued",
  "node-dispatched": "dispatched",
  "node-executing": "executing",
  "node-waiting": "waiting",
  "node-repairing": "repairing",
  "node-nudged": "nudged",
  "node-paused": "paused",
  "node-retried": "queued",
  "node-settled": "settled",
};

/**
 * 一条 workflow run 进度事件的结构化入参，与 contracts 的
 * DynamicWorkflowRunProgressPayload 同形；残缺输入仍由原 reducer 处理。
 * actorSessionId 是 run service 在 payload 外派生的身份，并非引擎的可观察事实。
 * 格式化展开后单独存放词汇表，原 reducer 继续 re-export，避免改变公开导入路径。
 */
export interface WorkflowRunProgressEnvelope {
  runId?: string;
  toolCallId?: string;
  sequence?: number;
  occurredAt?: number;
  eventType?: string;
  payload?: Record<string, unknown>;
  actorSessionId?: string;
}
