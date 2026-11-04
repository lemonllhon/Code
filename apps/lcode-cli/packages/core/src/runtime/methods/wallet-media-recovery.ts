import { ASK_USER_QUESTION_TOOL_NAME, AskUserQuestionAnsweredInputSchema } from "@lcode/contracts";
import { SessionEventType, createToolCallId, traceContextToLogContext } from "../deps.js";
import type { PermissionBrokerResult } from "../deps.js";
import { projectExecutionErrorPayload } from "../../errors/error-payload.js";
import { createTextOnlyRecoveryModel } from "../helpers/text-only-recovery-model.js";
import { createWalletMediaRecoveryQuestion } from "../helpers/wallet-media-recovery-question.js";
import { throwIfTurnAborted } from "../helpers/turn-errors.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import type { ModelStepExecution } from "./turn-model-step-types.js";
import { assertTurnRequestBranch } from "./turn-output-token-continuation.js";
import { drainInlineGuideForNextRequest } from "./turn-guide-drain.js";
import { sameModelSelection } from "./turn-model.js";

const WALLET_REJECTION_CODE = "wallet_request_not_supported";
const RECOVERY_CLIENT_ID = "runtime-media-recovery";

export async function tryWalletMediaRecovery(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  execution: ModelStepExecution,
  input: { error: unknown; safe: boolean; partialText: string; failedRequestId?: string },
): Promise<boolean> {
  const attribution = projectExecutionErrorPayload(input.error).attribution;
  if (attribution?.providerErrorCode !== WALLET_REJECTION_CODE) return false;
  runtime.logger?.warn("Provider rejected a request with wallet_request_not_supported", {
    ...traceContextToLogContext(execution.modelTraceContext),
    event: "model.request.wallet_rejected",
    providerId: execution.model.providerId,
    modelId: execution.model.modelId,
    requestId: input.failedRequestId,
    mediaCount: execution.requestMediaCount,
    statusCode: attribution.statusCode,
  });
  // 错误名不能证明图片是根因：只允许实际含媒体的安全失败进入用户主动选择的恢复路径。
  if (
    !input.safe ||
    input.partialText.length > 0 ||
    !execution.requestMediaCount ||
    state.mediaInputRecoveryAttempted ||
    state.turnAbortSignal.aborted ||
    !state.activeTurn
  )
    return false;
  assertTurnRequestBranch(runtime, state.turnRequestState);
  state.mediaInputRecoveryAttempted = true;
  const { english, question, continueLabel, stopLabel, requestInput } =
    createWalletMediaRecoveryQuestion(runtime.config.language);
  const requestId = `media-recovery-${crypto.randomUUID()}`;
  const toolCallId = createToolCallId();
  const trace = execution.modelTraceContext;
  const requested = runtime.createEvent(
    SessionEventType.PermissionRequested,
    {
      requestId,
      toolCallId,
      toolName: ASK_USER_QUESTION_TOOL_NAME,
      input: requestInput,
      riskLevel: "low",
      reason: question,
    },
    trace,
  );
  await runtime.appendEvent(requested, trace);
  state.events.push(requested);
  let result: PermissionBrokerResult;
  try {
    result = await runtime.permissionBroker.requestPermission(
      {
        requestId,
        toolCallId,
        toolName: ASK_USER_QUESTION_TOOL_NAME,
        input: requestInput,
        sessionId: runtime.sessionId,
        turnId: state.turnId,
        traceId: trace.traceId,
        mode: runtime.getMode(),
        ruleId: RECOVERY_CLIENT_ID,
        riskLevel: "low",
        sideEffectScope: "userInteraction",
        reason: question,
        requestedAt: runtime.now(),
      },
      { signal: state.turnAbortSignal },
    );
  } catch {
    // 交互通道失败只终止本次恢复，不能掩盖原供应商错误或伪造用户同意。
    result = { decision: "deny" };
    runtime.logger?.warn("Media recovery interaction failed", {
      ...traceContextToLogContext(trace),
      event: "model.request.media_recovery.interaction_failed",
      requestId,
    });
    if (state.turnAbortSignal.aborted) throwIfTurnAborted(state.turnAbortSignal);
  }
  throwIfTurnAborted(state.turnAbortSignal);
  assertTurnRequestBranch(runtime, state.turnRequestState);
  const resolved = runtime.createEvent(
    SessionEventType.PermissionResolved,
    {
      requestId,
      toolCallId,
      decision: result.decision,
      modifiedInput: result.modifiedInput,
    },
    trace,
  );
  await runtime.appendEvent(resolved, trace);
  state.events.push(resolved);
  const answered = AskUserQuestionAnsweredInputSchema.safeParse(result.modifiedInput);
  const answer = answered.success ? answered.data.answers?.[question]?.trim() : undefined;
  // 五分钟自动空答、Allow 无内容和选中但未提交都不是授权。
  if (result.decision === "deny" || !answer || answer === stopLabel) return false;
  const notes = answered.success ? answered.data.annotations?.[question]?.notes?.trim() : undefined;
  const description = answer === continueLabel ? notes : [answer, notes].filter(Boolean).join("\n");
  const text = english
    ? `For this turn, continue without sending media. Do not claim to have seen it.${description ? `\nMy description: ${description}` : " Use only the existing text context."}`
    : `本轮请省略媒体，仅依据文字继续，不要声称看到了媒体内容。${description ? `\n我的描述：${description}` : "使用已有文字上下文。"}`;
  // 回答复用原 guide admission/persistence/drain，不能另建输入队列或直接改 canonical history。
  const admission = await runtime.steerTurn({
    input: text,
    delivery: "guide",
    expectedTurnId: state.turnId,
    traceContext: trace,
    pendingInputId: requestId,
    source: "media_recovery_feedback",
  });
  if (admission.kind !== "queued") return false;
  while (runtime.hasInlineGuidePendingInput(state.activeTurn)) {
    if (!(await drainInlineGuideForNextRequest(runtime, state))) return false;
    if (state.drainedSteerForNextRequest?.pendingInputIds.includes(admission.pendingInputId)) break;
  }
  if (!state.drainedSteerForNextRequest?.pendingInputIds.includes(admission.pendingInputId))
    return false;
  throwIfTurnAborted(state.turnAbortSignal);
  assertTurnRequestBranch(runtime, state.turnRequestState);
  if (sameModelSelection(state.model, execution.model))
    state.model = createTextOnlyRecoveryModel(state.model);
  runtime.logger?.info("User authorized text-only media recovery", {
    ...traceContextToLogContext(trace),
    event: "model.request.media_recovery.authorized",
    providerId: execution.model.providerId,
    modelId: execution.model.modelId,
    requestId: input.failedRequestId,
    mediaCount: execution.requestMediaCount,
  });
  return true;
}
