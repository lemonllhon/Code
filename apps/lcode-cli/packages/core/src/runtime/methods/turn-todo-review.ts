import {
  CoreErrorType,
  isTodoToolName,
  TodoWriteOutputSchema,
  type ModelToolContract,
} from "@lcode/contracts";
import {
  systemReminderAttachmentEntry,
  todoReminderRuntimeMetadata,
} from "../../agent/message-history.js";
import { createMessageId, type ToolExecutionResult } from "../deps.js";
import {
  buildTodoReminderBody,
  isErrorForToolResult,
  shouldBuildTodoReminder,
} from "../helpers/index.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { hasLatestOverlayContent } from "./turn-live-overlay-cache.js";
import {
  isAutomationMutationRestrictedTurn,
  type RegularTurnLoopState,
} from "./turn-loop-state.js";
import {
  appendTurnRequestEntries,
  commitTurnRequestEntries,
} from "./turn-output-token-continuation.js";

type TodoReview = RegularTurnLoopState["todoReview"];

const CREATE_BATCHES = 3;
const CREATE_STEPS = 5;
const REFRESH_BATCHES = 6;

// 末项开始后可能只剩一批工具，十步一次的通用提醒来不及生效。只取本轮已落盘的
// TodoWrite 回执，不从执行成功、回复正文或上一轮遗留的清单推断任务是否完成。
export function nextTodoReview(
  previous: TodoReview,
  results: readonly Pick<ToolExecutionResult, "toolName" | "success" | "output">[],
): TodoReview {
  let current: NonNullable<TodoReview> = previous ?? {
    batches: 0,
    steps: 0,
    afterWork: false,
    checkpoint: "available",
  };
  if (current.checkpoint === "active") current = { ...current, checkpoint: "used" };
  let worked = false;
  let successes = 0;
  for (const result of results) {
    if (!isTodoToolName(result.toolName)) {
      worked = true;
      if (!isErrorForToolResult(result)) successes++;
    }
    if (result.toolName !== "TodoWrite" || !result.success) continue;
    const parsed = TodoWriteOutputSchema.safeParse(result.output);
    if (!parsed.success) continue;
    const { completed, total } = parsed.data.summary;
    // 成功清空或完成也算一次明确的写入，不能又当成从未建单。
    current = {
      ...(completed < total ? { progress: `${completed}/${total}` } : {}),
      afterWork: false,
      batches: 0,
      steps: 0,
      checkpoint: completed >= total ? "used" : "available",
    };
  }
  if (!worked) return current;
  return {
    ...current,
    afterWork: true,
    batches: current.batches + Number(successes > 0),
    steps: current.steps + successes,
  };
}

// 按已落盘的工作批次判断，单次并行检索或同一失败的重试不该打断简单任务。
function needsChecklistStep(runtime: AgentRuntimeInternal, state: RegularTurnLoopState) {
  const review = state.todoReview;
  if (!review || review.checkpoint === "used") return false;
  if (
    review.progress
      ? review.batches < REFRESH_BATCHES
      : review.batches < CREATE_BATCHES || review.steps < CREATE_STEPS
  )
    return false;
  const taskType = runtime.config.taskType;
  return (
    (!taskType || taskType === "interactive" || taskType === "fork") &&
    Boolean(runtime.sessionStore) &&
    Boolean(state.turnRecallQuery) &&
    !state.maxTurnsSoftWarningNotified &&
    (!state.pendingStreamRecoveryRequest || review.checkpoint === "active") &&
    !state.orchestration &&
    !isAutomationMutationRestrictedTurn(state) &&
    !runtime.getPlanEnabled()
  );
}

export function planTodoReminder(
  state: Pick<
    RegularTurnLoopState,
    "todoReview" | "maxTurnsWrapUpActive" | "automationCreateLimitReached"
  >,
  tools: readonly { name: string }[],
  recovering: boolean,
) {
  if (
    recovering ||
    state.maxTurnsWrapUpActive ||
    state.automationCreateLimitReached ||
    !tools.some((tool) => tool.name === "TodoWrite")
  )
    return;
  if (!state.todoReview?.progress || !state.todoReview.afterWork)
    return { kind: "periodic" } as const;
  return {
    kind: "review",
    content: `Before your final reply, check the latest checklist (${state.todoReview.progress} completed) against the actual results. If statuses changed, call TodoWrite with the full updated list first. Mark only verified work complete. Keep blocked or unverified items open and explain why. Do not repeat completed actions to update the checklist.`,
  } as const;
}

export async function prepareTurnTodoReminder(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  tools: ModelToolContract[],
  recovering: boolean,
): Promise<ModelToolContract[]> {
  const planned = planTodoReminder(state, tools, recovering);
  if (!planned) return tools;
  const request = state.turnRequestState;
  const review = state.todoReview;
  if (review && needsChecklistStep(runtime, state)) {
    // 部分供应商会把指定工具的 tool_choice 重置为 auto。只在本次正常请求收窄
    // 实际可见和可执行工具；保留原准入校验。下一步由常规能力投影恢复，不重试工作。
    const previous = state.capabilityRequest;
    const checklist = tools.filter((tool) => tool.name === "TodoWrite");
    state.capabilityRequest = {
      tools: checklist,
      candidateCount: previous?.candidateCount ?? tools.length,
      // 本步临时收窄不等于工作工具未注册。保留待办原准入，其他调用不执行也不排队。
      admit: (name, input) =>
        name === "TodoWrite" ? previous?.admit(name, input) : CoreErrorType.TodoReviewRequired,
    };
    // 无输出重试须重建同一个请求。只在收到工具结果或真实文本回复后消耗这次机会。
    review.checkpoint = "active";
    const action = review.progress ? "Update the checklist" : "Create the checklist";
    // 旧提示让模型随即继续工作，可能同一响应又发出命令。明确跨响应边界后才恢复工作工具。
    const content = `${action} for this multi-step task now. Call TodoWrite once with the full list of actual milestones, including remaining work, then end this response. Make no other tool calls in this response, in parallel or in sequence. Mark only verified results completed. Keep blocked or unverified steps open. Continue remaining work only on the next normal request, using the tools then available. Do not repeat earlier actions.`;
    if (!hasLatestOverlayContent(request.entries, "todo_review", content)) {
      appendTurnRequestEntries(request, [systemReminderAttachmentEntry("todo_review", content)]);
    }
    return checklist;
  }
  if (planned.kind === "review") {
    // 提示随首次相关工具结果固定，不能逐步移到请求末尾，破坏后续工作步骤的缓存前缀。
    if (!hasLatestOverlayContent(request.entries, "todo_review", planned.content)) {
      appendTurnRequestEntries(request, [
        systemReminderAttachmentEntry("todo_review", planned.content),
      ]);
      return tools;
    }
  }
  // 长任务照常刷新完整清单，避免首次核对之后发生压缩或长期未更新时只剩计数。
  if (!shouldBuildTodoReminder(request.entries)) return tools;
  const currentTodos = await runtime.readSessionTodosForContext(state.turnTraceContext);
  const reminderBody = buildTodoReminderBody(currentTodos);
  commitTurnRequestEntries(runtime, request, [
    systemReminderAttachmentEntry("todo_reminder", reminderBody),
  ]);
  await runtime.persistSyntheticUserNoticeForSession({
    messageID: createMessageId(),
    metadata: { runtimeMessage: todoReminderRuntimeMetadata() },
    sessionId: runtime.sessionId,
    source: "todo_reminder",
    text: reminderBody,
    traceContext: state.turnTraceContext,
  });
  return tools;
}

// 模型有时只在清单步骤输出过渡语，此时工作工具仍被收窄，不能把该步当成交付。
export function continueAfterChecklistText(state: RegularTurnLoopState): boolean {
  if (state.todoReview?.checkpoint !== "active") return false;
  state.todoReview.checkpoint = "used";
  appendTurnRequestEntries(state.turnRequestState, [
    systemReminderAttachmentEntry(
      "todo_review",
      "The checklist step has ended. Normal tools are available again. Continue the remaining task or report the verified outcome. Do not repeat work already performed.",
    ),
  ]);
  return true;
}
