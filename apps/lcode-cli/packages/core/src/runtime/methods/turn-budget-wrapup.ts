import { systemReminderAttachmentEntry } from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { appendTurnRequestEntries } from "./turn-output-token-continuation.js";

/**
 * 根因：config.maxTurns 过去只写入子智能体配置而未在主循环检查，导致只读审查等角色可无限翻滚 20+ 轮；
 * 此外旧实现把 turn_budget_wrapup 写入了 canonical history 且计入压缩/续跑重试步，导致恢复轮次残留收口提示或提前截断。
 * 修复依据：按 budgetedModelStepCount 在最后一个允许的预算步进入收口态，以纯 turn-local 方式注入提示并下架工具。
 */
export function prepareMaxTurnsWrapUpForModelStep(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  outputTokenRecoveryActive: boolean,
): void {
  if (outputTokenRecoveryActive) return;
  const configuredMaxTurns =
    typeof runtime.config.maxTurns === "number" &&
    Number.isFinite(runtime.config.maxTurns) &&
    runtime.config.maxTurns >= 1
      ? Math.floor(runtime.config.maxTurns)
      : undefined;
  const budgetedSteps = state.budgetedModelStepCount ?? 0;
  if (configuredMaxTurns !== undefined && budgetedSteps >= configuredMaxTurns - 1) {
    state.maxTurnsWrapUpActive = true;
  }
  if (state.maxTurnsWrapUpActive && !state.maxTurnsWrapUpNotified) {
    state.maxTurnsWrapUpNotified = true;
    // 纯 turn-local 注入（appendTurnRequestEntries），不污染 canonical runtime.messageHistory。
    appendTurnRequestEntries(state.turnRequestState, [
      systemReminderAttachmentEntry(
        "turn_budget_wrapup",
        `Final turn budget reached (${configuredMaxTurns} steps). Do NOT call any more tools; immediately synthesize your final concise report using the evidence already gathered, explicitly noting any unverified gaps.`,
      ),
    ]);
  }
}

/**
 * 拦截本地硬终止态（定时任务上限 / 子智能体 maxTurns 收口步）的幻觉工具调用。
 * 注意：maxTurns 收口步在正文为空时不立即填充兜底文本，先允许外层执行上下文溢出压缩、
 * 输出截断续写与异常空响应恢复，仅在确认结束且仍为空时由 ensureMaxTurnsWrapUpFallbackText 兜底。
 */
export function suppressLocalTerminalToolCalls<T>(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  toolCalls: T[],
): {
  skipRecoveryForTerminal: boolean;
  maxTurnsTerminal: boolean;
  hallucinatedToolsDropped: boolean;
  toolCalls: T[];
} {
  const maxTurnsTerminal = state.maxTurnsWrapUpActive === true;
  if (state.automationCreateLimitReached && toolCalls.length > 0) {
    runtime.logger?.warn("Ignored tool calls after automation create limit was reached", {
      event: "automation.create_limit.tool_calls_ignored",
      module: "core.runtime",
      status: "completed",
      toolCallCount: toolCalls.length,
    });
    state.modelResponse = buildAutomationCreateLimitFallback(state.input);
    return {
      skipRecoveryForTerminal: true,
      maxTurnsTerminal,
      hallucinatedToolsDropped: true,
      toolCalls: [],
    };
  }
  if (state.automationCreateLimitReached && state.modelResponse.trim().length === 0) {
    state.modelResponse = buildAutomationCreateLimitFallback(state.input);
    return {
      skipRecoveryForTerminal: true,
      maxTurnsTerminal,
      hallucinatedToolsDropped: false,
      toolCalls,
    };
  }
  if (maxTurnsTerminal && toolCalls.length > 0) {
    runtime.logger?.warn("Ignored tool calls after subagent maxTurns budget was reached", {
      event: "subagent.max_turns.tool_calls_ignored",
      module: "core.runtime",
      status: "completed",
      maxTurns: runtime.config.maxTurns,
      modelStepCount: state.modelStepCount,
      budgetedModelStepCount: state.budgetedModelStepCount ?? 0,
      toolCallCount: toolCalls.length,
    });
    return {
      skipRecoveryForTerminal: true,
      maxTurnsTerminal,
      hallucinatedToolsDropped: true,
      toolCalls: [],
    };
  }
  return {
    skipRecoveryForTerminal: state.automationCreateLimitReached === true,
    maxTurnsTerminal,
    hallucinatedToolsDropped: false,
    toolCalls,
  };
}

export function ensureMaxTurnsWrapUpFallbackText(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): void {
  if (state.maxTurnsWrapUpActive && state.modelResponse.trim().length === 0) {
    state.modelResponse = buildMaxTurnsWrapUpFallback(state.input, runtime.config.maxTurns);
  }
}

function buildAutomationCreateLimitFallback(input: string): string {
  if (/\p{Script=Han}/u.test(input)) {
    return "定时任务已达到 20 个上限，本次未创建。请前往“自动化”手动删除一个已有任务后重试。";
  }
  return "The limit of 20 scheduled tasks has been reached, so no task was created. Manually delete an existing task on the Automations page, then try again.";
}

function buildMaxTurnsWrapUpFallback(input: string, maxTurns?: number): string {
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
