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
  readRawFinishReason,
  shouldBuildTodoReminder,
} from "../helpers/index.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RuntimeModelTextResult } from "../types.js";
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
const WORK_TOOLS = new Set(["Read", "Glob", "Grep", "Edit", "Write", "Bash", "BashBatch", "Git"]);
const CHECKLIST_SCOPE =
  "Only this request is temporarily limited to TodoWrite. Normal tools will be selected again on the next request under the existing permissions. Do not infer missing tools or write a user-facing reply.";
const STABLE_CATALOG_SCOPE =
  "For this response, use TodoWrite alone without a user-facing reply. Other declared tools stay registered. This instruction expires when the checklist result arrives.";

// 供应商原生工具和自带执行器的工具可以绕过 Runtime 的逐调用准入，不能随专步保留。
function isRuntimeTool(tool: ModelToolContract): boolean {
  return !tool.providerNative && tool.executionMode !== "providerNative" && !tool.execute;
}

function restoredToolNotice(tools: ModelToolContract[]): string {
  // 仅引用本次投影中已声明的内置工具。早先成功的调用不代表现在仍然可用或已经获得授权。
  const names = tools
    .filter((tool) => WORK_TOOLS.has(tool.name) && isRuntimeTool(tool))
    .map((tool) => tool.name);
  return names.length
    ? ` This request declares ${names.join(", ")} under the current permissions.`
    : "";
}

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
  if (current.checkpoint === "resume" || current.checkpoint === "resume-pending") {
    current = { ...current, checkpoint: "available" };
  }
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
    const { completed, total, inProgress } = parsed.data.summary;
    // 只有清单专用步的成功回执需要解除临时限制。普通更新和同批工作不能触发补跑。
    const resume = previous?.checkpoint === "active" && results.length === 1 && completed < total;
    // 只剩待处理项时也要明确解除专步限制，否则模型可能沿用“不要答复”而空停。
    // 只有真实进行中项能触发后续的进度预告检查。
    const restore = inProgress > 0 ? "resume" : "resume-pending";
    // 成功清空或完成也算一次明确的写入，不能又当成从未建单。
    current = {
      ...(completed < total ? { progress: `${completed}/${total}` } : {}),
      afterWork: false,
      batches: 0,
      steps: 0,
      checkpoint: completed >= total ? "used" : resume ? restore : "available",
      ...(resume ? { checkpointInput: previous.checkpointInput } : {}),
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
  return canReviewChecklist(runtime, state);
}

function canReviewChecklist(runtime: AgentRuntimeInternal, state: RegularTurnLoopState) {
  const taskType = runtime.config.taskType;
  return (
    (!taskType || taskType === "interactive" || taskType === "fork") &&
    Boolean(runtime.sessionStore) &&
    Boolean(state.turnRecallQuery) &&
    !state.maxTurnsSoftWarningNotified &&
    (!state.pendingStreamRecoveryRequest || state.todoReview?.checkpoint === "active") &&
    !state.turnAbortSignal.aborted &&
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
): Promise<{ tools: ModelToolContract[]; checklistOnly?: true }> {
  const planned = planTodoReminder(state, tools, recovering);
  const request = state.turnRequestState;
  const review = state.todoReview;
  const stableCatalog = state.model?.properties.requiresStableToolCatalog === true;
  const restoreTools = review?.checkpoint === "resume" || review?.checkpoint === "resume-pending";
  // 同一轮内也可能收到新的用户引导。不能把旧清单的工具限制或继续提示移交给新输入。
  if (
    (review?.checkpoint === "active" || restoreTools) &&
    review.checkpointInput !== state.currentUserMessageId
  ) {
    review.checkpoint = review.checkpoint === "active" ? "used" : "available";
    return { tools };
  }
  // 上一次只开放 TodoWrite 的指令仍在该轮上下文中。明确它已经失效，避免下一次只汇报进度就收尾。
  if (restoreTools) {
    if (
      !planned ||
      !canReviewChecklist(runtime, state) ||
      !tools.some((tool) => !isTodoToolName(tool.name))
    ) {
      review.checkpoint = "available";
      return { tools };
    }
    const notice = stableCatalog ? restoredToolNotice(tools) : "";
    const content = `The checklist update is complete. Normal tools are available again.${notice} Continue the original task from the existing results. If the work is complete, give the answer now. Otherwise take the next authorized action. Do not repeat completed work. If blocked, explain what is needed or ask for the missing input.`;
    if (!hasLatestOverlayContent(request.entries, "todo_review", content))
      appendTurnRequestEntries(request, [systemReminderAttachmentEntry("todo_review", content)]);
    return { tools };
  }
  if (!planned) {
    // 仅思考或截断后的续写已恢复正常工具，不能继承上一请求的清单限制或再次续跑。
    if (review?.checkpoint === "active") review.checkpoint = "used";
    return { tools };
  }
  if (review && needsChecklistStep(runtime, state)) {
    // 有状态桥接在工具目录先缩小再恢复时会丢失原续接。仅保持本次客户端声明稳定，
    // 不改变专步准入，也不依赖供应商是否遵守 tool_choice。
    const previous = state.capabilityRequest;
    const checklist = tools.filter((tool) =>
      stableCatalog ? isRuntimeTool(tool) : tool.name === "TodoWrite",
    );
    state.capabilityRequest = {
      tools: checklist,
      candidateCount: previous?.candidateCount ?? tools.length,
      // 本步临时收窄不等于工作工具未注册。保留待办原准入，其他调用不执行也不排队。
      admit: (name, input) =>
        name === "TodoWrite" ? previous?.admit(name, input) : CoreErrorType.TodoReviewRequired,
    };
    // 无输出重试须重建同一个请求。只在收到工具结果或真实文本回复后消耗这次机会。
    review.checkpoint = "active";
    review.checkpointInput = state.currentUserMessageId;
    const action = review.progress ? "Update the checklist" : "Create the checklist";
    // “结束回复”可能让模型在清单回执后误结束主任务。只限制这一批调用，不下达结束指令。
    const scope = stableCatalog ? STABLE_CATALOG_SCOPE : CHECKLIST_SCOPE;
    const content = `${action} for this multi-step task now. ${scope} Call TodoWrite once with the full list of actual milestones, including remaining work. Make no other tool calls in this response. Mark only verified results completed. Keep blocked or unverified steps open. Wait for the TodoWrite result before continuing the original task.`;
    if (!hasLatestOverlayContent(request.entries, "todo_review", content)) {
      appendTurnRequestEntries(request, [systemReminderAttachmentEntry("todo_review", content)]);
    }
    return { tools: checklist, checklistOnly: true };
  }
  if (planned.kind === "review") {
    // 提示随首次相关工具结果固定，不能逐步移到请求末尾，破坏后续工作步骤的缓存前缀。
    if (!hasLatestOverlayContent(request.entries, "todo_review", planned.content)) {
      appendTurnRequestEntries(request, [
        systemReminderAttachmentEntry("todo_review", planned.content),
      ]);
      return { tools };
    }
  }
  // 长任务照常刷新完整清单，避免首次核对之后发生压缩或长期未更新时只剩计数。
  if (!shouldBuildTodoReminder(request.entries)) return { tools };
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
  return { tools };
}

// 仅专用请求的正常正文属于内部草稿。供应商可能将拒答归一成 stop，必须保留真实终态。
export function isOrdinaryChecklistReply(result: RuntimeModelTextResult): boolean {
  if (result.nativeIncomplete || result.reasoningOnlyStop || result.blankStop) return false;
  if (result.toolCalls?.some((call) => call.providerExecuted)) return false;
  if (result.finishReason !== "stop" && result.finishReason !== "tool-calls") return false;
  const raw = readRawFinishReason(result.providerMetadata)?.trim();
  return !raw || /^(?:stop|end_turn|stop_sequence|completed|tool_use|tool[-_]calls)$/iu.test(raw);
}

const MAX_PROGRESS_CHARS = 240;

// 只识别简短、明确要继续做事的过渡句。待办未勾选、交付后的建议和用户需要作答都不是执行许可。
function isProgressOnly(text: string): boolean {
  if (!text || text.length > MAX_PROGRESS_CHARS || /[?？]|\n\s*\n|\x60{3}/u.test(text))
    return false;
  if (
    /等待|待[你您审]|审批|批准|授权|权限|确认|同意|征得|需|请|受阻|阻塞|中断|暂停|停止|取消|失败|无法|不|尚未|如果|前提|前先|建议|可选|仅供|你|您/u.test(
      text,
    )
  )
    return false;
  if (
    /\b(?:wait\w*|await\w*|block\w*|fail\w*|cannot|unable|need\w*|pending|approv\w*|permission|consent|authoriz\w*|confirm\w*|stop\w*|cancel\w*|paus\w*|not|unless|if|once|until|when|after|you|your|recommend\w*)\b|n['’]t\b/iu.test(
      text,
    )
  )
    return false;
  // 预告之后可能已给出最终结果。只看末句，保留版本号、路径和命令中的点号。
  const last =
    text
      .replace(/[。.!！]+$/u, "")
      .split(/[。！!\n]|\.\s+/u)
      .at(-1)
      ?.trim() ?? "";
  return (
    /(?:^|[，,；;：:\s])我?(?:接下来|下一步|随后|下面)[，,：:\s]*我?(?:将|会)?(?:继续|开始|直接)?(?:执行|运行|验证|检查|测试|核对|处理|修改|修复|构建|提交|推送|更新|完成|实现|排查|调用)/u.test(
      last,
    ) ||
    /(?:^|[;:]\s+)next[, :]+I(?:['’]ll| will| am going to)\s+(?:run|execute|verify|check|test|review|fix|update|build|implement|inspect|compare|validate)\b/iu.test(
      last,
    )
  );
}

export function continueAfterChecklistText(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  result: RuntimeModelTextResult | undefined,
): boolean {
  const review = state.todoReview;
  if (review?.checkpoint === "resume-pending") {
    review.checkpoint = "available";
    return false;
  }
  if (!review || (review.checkpoint !== "active" && review.checkpoint !== "resume")) return false;
  const resumed = review.checkpoint === "resume";
  // 在任何收尾分支之前消耗这一次机会，后台结果、引导和 Stop hook 不能让旧请求再次续跑。
  review.checkpoint = resumed ? "available" : "used";
  if (
    !result ||
    result.finishReason !== "stop" ||
    !isOrdinaryChecklistReply(result) ||
    result.toolCalls?.length ||
    !canReviewChecklist(runtime, state) ||
    review.checkpointInput !== state.currentUserMessageId
  )
    return false;
  if (resumed) {
    if (state.checklistProgressRechecked || !isProgressOnly(state.modelResponse.trim()))
      return false;
    state.checklistProgressRechecked = true;
  }
  appendTurnRequestEntries(state.turnRequestState, [
    systemReminderAttachmentEntry(
      "todo_review",
      resumed
        ? "Your last message announced a next step. If that work is still authorized and actionable, take the next action now. Otherwise report the verified outcome or the blocker. Do not repeat prior actions."
        : "The checklist step has ended. Normal tools are available again. Continue the remaining task or report the verified outcome. Do not repeat work already performed.",
    ),
  ]);
  return true;
}
