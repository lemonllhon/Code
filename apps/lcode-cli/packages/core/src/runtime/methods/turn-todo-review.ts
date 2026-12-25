import { isTodoToolName, TodoWriteOutputSchema } from "@lcode/contracts";
import {
  systemReminderAttachmentEntry,
  todoReminderRuntimeMetadata,
} from "../../agent/message-history.js";
import { createMessageId, type ToolExecutionResult } from "../deps.js";
import { buildTodoReminderBody, shouldBuildTodoReminder } from "../helpers/index.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { hasLatestOverlayContent } from "./turn-live-overlay-cache.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import {
  appendTurnRequestEntries,
  commitTurnRequestEntries,
} from "./turn-output-token-continuation.js";

type TodoReview = RegularTurnLoopState["todoReview"];

// 末项开始后可能只剩一批工具，十步一次的通用提醒来不及生效。只取本轮已落盘的
// TodoWrite 回执，不从执行成功、回复正文或上一轮遗留的清单推断任务是否完成。
export function nextTodoReview(
  previous: TodoReview,
  results: readonly Pick<ToolExecutionResult, "toolName" | "success" | "output">[],
): TodoReview {
  let current = previous;
  let worked = false;
  for (const result of results) {
    if (!isTodoToolName(result.toolName)) worked = true;
    if (result.toolName !== "TodoWrite" || !result.success) continue;
    const parsed = TodoWriteOutputSchema.safeParse(result.output);
    if (!parsed.success) continue;
    const { completed, total } = parsed.data.summary;
    current =
      completed < total ? { progress: `${completed}/${total}`, afterWork: false } : undefined;
  }
  return worked && current && !current.afterWork ? { ...current, afterWork: true } : current;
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
  if (!state.todoReview?.afterWork) return { kind: "periodic" } as const;
  return {
    kind: "review",
    content: `Before your final reply, check the latest checklist (${state.todoReview.progress} completed) against the actual results. If statuses changed, call TodoWrite with the full updated list first. Mark only verified work complete. Keep blocked or unverified items open and explain why. Do not repeat completed actions to update the checklist.`,
  } as const;
}

export async function prepareTurnTodoReminder(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  tools: readonly { name: string }[],
  recovering: boolean,
) {
  const planned = planTodoReminder(state, tools, recovering);
  if (!planned) return;
  const request = state.turnRequestState;
  if (planned.kind === "review") {
    // 提示随首次相关工具结果固定，不能逐步移到请求末尾，破坏后续工作步骤的缓存前缀。
    if (!hasLatestOverlayContent(request.entries, "todo_review", planned.content)) {
      appendTurnRequestEntries(request, [
        systemReminderAttachmentEntry("todo_review", planned.content),
      ]);
      return;
    }
  }
  // 长任务照常刷新完整清单，避免首次核对之后发生压缩或长期未更新时只剩计数。
  if (!shouldBuildTodoReminder(request.entries)) return;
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
}
