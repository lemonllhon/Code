import {
  InterruptedMemoryReviewSchema,
  MEMORY_REVIEW_TOOL_NAME,
  MemoryReviewResultSchema,
} from "@lcode/contracts";
import { createRuntimeAssistantEntry } from "../../agent/message-history.js";
import { SessionEventType, createMessageId, createPartId, createToolCallId } from "../deps.js";
import type { ToolExecutionResult } from "../../tool/types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { throwIfTurnAborted } from "../helpers/turn-errors.js";
import { persistAssistantContent } from "./assistant-content-persistence.js";
import {
  isAutomationMutationRestrictedTurn,
  type RegularTurnLoopState,
} from "./turn-loop-state.js";
import { commitTurnRequestEntries } from "./turn-output-token-continuation.js";
import { persistPendingToolPart } from "./tool-part-persistence.js";
import { persistModelStepToolResults } from "./turn-tool-result-persistence.js";

/** 命令的作用域和工具输入由已接纳的用户轮固定，避免模型漏调或转用跨会话审阅。 */
export async function runSessionMemoryCommand(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  focus: string,
): Promise<void> {
  const trace = state.turnTraceContext;
  const english = runtime.config.language?.startsWith("en") === true;
  const available =
    runtime.memoryRoot &&
    !state.toolDisallowlist?.includes(MEMORY_REVIEW_TOOL_NAME) &&
    runtime.getTools(state.model).some((tool) => tool.name === MEMORY_REVIEW_TOOL_NAME);
  if (!available) {
    state.modelResponse = english
      ? "Project Memory review is unavailable. Check the workspace memory setting and tool permissions."
      : "此工作区暂时无法整理项目记忆，请检查项目记忆设置和工具权限。";
  } else {
    const input = {
      action: "create",
      query: focus || "Review durable project knowledge from the current chat.",
    };
    const call = { id: createToolCallId(), name: MEMORY_REVIEW_TOOL_NAME, input };
    const assistantMessageId = createMessageId();
    const created = Date.now();
    const partID = createPartId();
    await runtime.persistAssistantMessage(
      assistantMessageId,
      state.userMessageId,
      created,
      undefined,
      trace,
      state.model,
    );
    await persistPendingToolPart(runtime, {
      assistantMessageId,
      declarationIndex: 0,
      input,
      partID,
      toolCall: call,
      traceContext: trace,
      model: state.model,
    });
    commitTurnRequestEntries(runtime, state.turnRequestState, [
      createRuntimeAssistantEntry("", [call], undefined, state.model),
    ]);
    const schedule = await runtime.scheduleTools([call]);
    state.events.push(
      ...(await runtime.emitToolScheduledEvents([call], schedule, assistantMessageId, trace)),
    );
    const execution = await runtime.executeTools([call], schedule, {
      sessionMemoryCommandId: state.userMessageId,
      model: state.model,
      signal: state.turnAbortSignal,
      automationTurn: isAutomationMutationRestrictedTurn(state),
      traceContext: trace,
    });
    state.events.push(...execution.events);
    await persistModelStepToolResults.call(
      runtime,
      state,
      { assistantMessageId, modelTraceContext: trace },
      {
        results: execution.results,
        toolParts: new Map([[call.id, { partID, declarationIndex: 0, input, startedAt: created }]]),
        toolCallById: new Map([[call.id, call]]),
        streamedResultsById: new Map(),
      },
    );
    await runtime.persistAssistantMessage(
      assistantMessageId,
      state.userMessageId,
      created,
      { completed: Date.now(), finish: "tool-calls" },
      trace,
      state.model,
    );
    state.toolCallCount++;
    throwIfTurnAborted(state.turnAbortSignal);
    state.modelResponse = sessionMemoryReceipt(execution.results[0], english);
  }
  const receipt = createMessageId();
  const now = Date.now();
  await runtime.persistAssistantMessage(
    receipt,
    state.userMessageId,
    now,
    { completed: now, finish: "stop" },
    trace,
    state.model,
  );
  await persistAssistantContent(runtime, {
    assistantMessageId: receipt,
    createdAt: now,
    text: state.modelResponse,
    traceContext: trace,
  });
  commitTurnRequestEntries(runtime, state.turnRequestState, [
    createRuntimeAssistantEntry(state.modelResponse, undefined, undefined, state.model),
  ]);
  // 实时投影只消费正文事件；TurnComplete.response 本身不会创建可见消息行。
  const event = runtime.createEvent(
    SessionEventType.ModelStreaming,
    { kind: "text_delta", assistantMessageId: receipt, delta: state.modelResponse, done: false },
    trace,
  );
  await runtime.appendEvent(event, trace);
  state.events.push(event);
  state.stableProductStartMessageId = state.userMessageId;
  state.stableBoundaryAssistantMessageId = receipt;
  state.historyRoundCount = 1;
}

function sessionMemoryReceipt(result: ToolExecutionResult | undefined, english: boolean): string {
  if (!result?.success) {
    const failure = InterruptedMemoryReviewSchema.safeParse(result?.output);
    if (!failure.success) throw new Error(result?.error?.message ?? "Project Memory review failed");
    const { phase, reason } = failure.data;
    if (english) {
      const stage = phase === "generation" ? "Candidate generation" : "Independent verification";
      if (reason === "source_unavailable")
        return `${stage} stopped because the review evidence could not be read or verified within the current scope. No project memory was saved.`;
      return `${stage} stopped because ${reason === "output_truncated" ? "the model reached its output limit" : "the model context was full"}. No project memory was saved.`;
    }
    const stage = phase === "generation" ? "候选生成" : "独立核验";
    if (reason === "source_unavailable")
      return `${stage}阶段无法读取或确认当前范围内的证据，本次未保存项目记忆。`;
    return `${stage}阶段${reason === "output_truncated" ? "达到模型输出上限" : "的模型上下文空间不足"}，本次未保存项目记忆。`;
  }
  const review = MemoryReviewResultSchema.parse(result.output);
  const { appliedCount, rejectedCount, conflictCount, skippedReason, partial } = review;
  let summary = english
    ? `Saved ${appliedCount}, rejected ${rejectedCount}, conflicts ${conflictCount}.`
    : `已保存 ${appliedCount} 条，核验未通过 ${rejectedCount} 条，版本冲突 ${conflictCount} 条。`;
  if (skippedReason)
    summary = english ? `Review skipped (${skippedReason}).` : `已跳过整理（${skippedReason}）。`;
  else if (review.status === "no-change")
    summary = english ? "No new project memory to save." : "当前会话没有需要新增或更新的项目记忆。";
  return partial
    ? summary + (english ? " Coverage was partial." : " 本次仅覆盖了部分可用证据。")
    : summary;
}
