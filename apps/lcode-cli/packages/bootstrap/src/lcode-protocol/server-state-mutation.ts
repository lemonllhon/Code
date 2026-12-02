import type { LCodeStateUpdatedNotification } from "@lcode/shared";
import { mapSessionSettings } from "./mapper.js";
import type {
  LCodeProtocolAgentServerContext,
  LCodeProtocolSessionRecord,
} from "./server-types.js";

/**
 * 纯配置类 mutation reason：只改会话选型，不算用户活动。
 * 与 isConfigOnlySessionEvent 同一裁决——record.updatedAt 是 sessions-index
 * lastActivityAt / snapshot.session.updatedAt（task index 排序时间）的事实源，
 * 切模型/切思考深度/切模式不能把任务顶到列表最前。
 */
const CONFIG_ONLY_MUTATION_REASONS = new Set([
  "model_changed",
  "thought_level_changed",
  "mode_changed",
]);

export function emitProtocolStateUpdated(
  context: LCodeProtocolAgentServerContext,
  record: LCodeProtocolSessionRecord,
  reason: string,
  patch: unknown,
): void {
  const notification: LCodeStateUpdatedNotification = {
    patch,
    reason,
    revision: record.stateRevision,
    scope: "session",
    sessionId: record.app.sessionId,
    type: "state.updated",
    workspace: record.workspace,
  };
  context.notify({ method: "state.updated", params: notification });
}

export function markProtocolPromptAccepted(
  context: LCodeProtocolAgentServerContext,
  record: LCodeProtocolSessionRecord,
  reason: string,
) {
  record.stateRevision++;
  record.updatedAt = Date.now();
  emitProtocolStateUpdated(context, record, reason, { status: "running" });
  return {
    accepted: true as const,
    sessionId: record.app.sessionId,
    stateRevision: record.stateRevision,
  };
}

export async function prepareProtocolStateMutation(
  context: LCodeProtocolAgentServerContext,
  record: LCodeProtocolSessionRecord,
  reason: string,
  ensureModelAvailable: (
    context: LCodeProtocolAgentServerContext,
    record: LCodeProtocolSessionRecord,
  ) => Promise<unknown>,
): Promise<void> {
  if (!record.activeAbortController) {
    // provider registry 可能在 turn 运行中删除当前模型。更新时不能改写在途请求；turn/compact/
    // goal continuation 释放 active lock 后统一经过此安全边界，立即完成同一 Agent fallback，
    // 无需等待用户下一次发送，也不把兜底职责重新交给 renderer。
    await ensureModelAvailable(context, record);
  }
  record.stateRevision++;
  if (!CONFIG_ONLY_MUTATION_REASONS.has(reason)) {
    record.updatedAt = Date.now();
  }
}

/**
 * 轻量状态广播：仅计算当前会话 settings 并发出 state.updated，不读 SQLite 全量历史也不建完整快照。
 * 根因：长会话（5k+ 消息 / 70MB+ parts）在编辑重发与取消收尾期连发多次全量 snapshot 会引发数秒卡顿与 700MB 堆尖峰。
 */
export async function emitLightweightProtocolStateMutation(
  context: LCodeProtocolAgentServerContext,
  record: LCodeProtocolSessionRecord,
  reason: string,
  ensureModelAvailable: (
    context: LCodeProtocolAgentServerContext,
    record: LCodeProtocolSessionRecord,
  ) => Promise<unknown>,
): Promise<void> {
  await prepareProtocolStateMutation(context, record, reason, ensureModelAvailable);
  const runtimeProjection = await record.app.runtime.getProjection();
  const settings = await mapSessionSettings(record.app, {
    currentModelContextWindow: runtimeProjection.contextWindow,
    modelAvailability: "current",
  });
  emitProtocolStateUpdated(context, record, reason, settings);
}
