import { systemReminderAttachmentEntry } from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { commitTurnRequestEntries } from "./turn-output-token-continuation.js";

/**
 * 根因：config.maxTurns 过去只写入子智能体配置而未在主循环检查，导致只读审查等角色可无限翻滚 20+ 轮。
 * 修复依据：在最后一个允许的模型步进入收口态（下架 tools + 注入紧凑收口提示），保证产出完整结论并硬收敛在 maxTurns 内。
 */
export function prepareMaxTurnsWrapUpForModelStep(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): void {
  const configuredMaxTurns =
    typeof runtime.config.maxTurns === "number" &&
    Number.isFinite(runtime.config.maxTurns) &&
    runtime.config.maxTurns >= 1
      ? Math.floor(runtime.config.maxTurns)
      : undefined;
  if (configuredMaxTurns !== undefined && state.modelStepCount >= configuredMaxTurns - 1) {
    state.maxTurnsWrapUpActive = true;
  }
  if (state.maxTurnsWrapUpActive && !state.maxTurnsWrapUpNotified) {
    state.maxTurnsWrapUpNotified = true;
    commitTurnRequestEntries(runtime, state.turnRequestState, [
      systemReminderAttachmentEntry(
        "turn_budget_wrapup",
        `Final turn budget reached (${configuredMaxTurns} steps). Do NOT call any more tools; immediately synthesize your final concise report using the evidence already gathered, explicitly noting any unverified gaps.`,
      ),
    ]);
  }
}

/**
 * 处理本地硬终止态（定时任务上限 / 子智能体 maxTurns 收口步）：
 * 即使 provider 在 tools=[] 后仍幻觉出工具调用，也直接拦截并补齐非空兜底回复，避免继续循环。
 */
export function applyLocalTerminalToolSuppression<T>(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  toolCalls: T[],
): { localTerminalResponse: boolean; toolCalls: T[] } {
  const maxTurnsTerminal = state.maxTurnsWrapUpActive === true;
  const localTerminalResponse = state.automationCreateLimitReached === true || maxTurnsTerminal;
  if (state.automationCreateLimitReached && toolCalls.length > 0) {
    runtime.logger?.warn("Ignored tool calls after automation create limit was reached", {
      event: "automation.create_limit.tool_calls_ignored",
      module: "core.runtime",
      status: "completed",
      toolCallCount: toolCalls.length,
    });
    state.modelResponse = buildAutomationCreateLimitFallback(state.input);
    return { localTerminalResponse, toolCalls: [] };
  }
  if (state.automationCreateLimitReached && state.modelResponse.trim().length === 0) {
    state.modelResponse = buildAutomationCreateLimitFallback(state.input);
    return { localTerminalResponse, toolCalls };
  }
  if (maxTurnsTerminal && toolCalls.length > 0) {
    runtime.logger?.warn("Ignored tool calls after subagent maxTurns budget was reached", {
      event: "subagent.max_turns.tool_calls_ignored",
      module: "core.runtime",
      status: "completed",
      maxTurns: runtime.config.maxTurns,
      modelStepCount: state.modelStepCount,
      toolCallCount: toolCalls.length,
    });
    if (state.modelResponse.trim().length === 0) {
      state.modelResponse = buildMaxTurnsWrapUpFallback(state.input, runtime.config.maxTurns);
    }
    return { localTerminalResponse, toolCalls: [] };
  }
  if (maxTurnsTerminal && state.modelResponse.trim().length === 0) {
    state.modelResponse = buildMaxTurnsWrapUpFallback(state.input, runtime.config.maxTurns);
  }
  return { localTerminalResponse, toolCalls };
}

export function buildAutomationCreateLimitFallback(input: string): string {
  if (/\p{Script=Han}/u.test(input)) {
    return "定时任务已达到 20 个上限，本次未创建。请前往“自动化”手动删除一个已有任务后重试。";
  }
  return "The limit of 20 scheduled tasks has been reached, so no task was created. Manually delete an existing task on the Automations page, then try again.";
}

export function buildMaxTurnsWrapUpFallback(input: string, maxTurns?: number): string {
  const limitLabel =
    typeof maxTurns === "number" && maxTurns >= 1 ? String(Math.floor(maxTurns)) : "";
  if (/\p{Script=Han}/u.test(input)) {
    return limitLabel
      ? `已达到本子任务最大轮次预算（${limitLabel} 轮），停止继续调用工具并结束执行。`
      : "已达到本子任务最大轮次预算，停止继续调用工具并结束执行。";
  }
  return limitLabel
    ? `Reached the subagent turn budget (${limitLabel} steps); stopped further tool calls.`
    : "Reached the subagent turn budget; stopped further tool calls.";
}
