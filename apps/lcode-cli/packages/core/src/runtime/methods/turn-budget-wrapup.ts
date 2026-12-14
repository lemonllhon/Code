import type { ModelToolChoice } from "@lcode/contracts";
import {
  createRuntimeUserEntry,
  systemReminderAttachmentEntry,
} from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { appendTurnRequestEntries } from "./turn-output-token-continuation.js";

const MAX_TURNS_WRAPUP_RESCUE_PROMPT =
  "Your previous tool call(s) were blocked because the turn budget is exhausted. Do NOT call any tools. Reply now in plain text with your complete final report summarizing all findings, file:line evidence, and any unverified gaps gathered so far.";

/**
 * 根因：config.maxTurns 过去只写入子智能体配置而未在主循环检查，且收口步直接删光 tools 而未设
 * toolChoice="none"、未提前预警，导致模型在最后一步仍按惯性发幻觉工具调用并以 0 字触发兜底丢报告。
 * 修复依据：
 * 1) maxTurns >= 3 时在倒数第 2 步（剩余 1 个工具步）纯 turn-local 软预警；
 * 2) 最后一步保持 tools 前缀以命中 KV-Cache，同时显式传 toolChoice="none" 禁止工具调用；
 * 3) 若上游模型仍返回 0 字 + 幻觉工具调用，允许最多 1 次 tools=[] 的 user 角色纯文本抢救重试。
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
  if (
    configuredMaxTurns !== undefined &&
    configuredMaxTurns >= 3 &&
    budgetedSteps === configuredMaxTurns - 2 &&
    !state.maxTurnsSoftWarningNotified
  ) {
    state.maxTurnsSoftWarningNotified = true;
    appendTurnRequestEntries(state.turnRequestState, [
      systemReminderAttachmentEntry(
        "turn_budget_wrapup",
        `Turn budget notice: 1 tool step remaining before final synthesis (${configuredMaxTurns}-step limit). Batch any essential remaining checks into this step so you can deliver your complete final report next.`,
      ),
    ]);
  }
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

/** 收口步在保留 tools 前缀的前提下显式传 toolChoice="none"；无工具或抢救步不传 toolChoice 防止 API 拒收。 */
export function resolveTurnModelToolChoice(
  state: RegularTurnLoopState,
  tools: readonly unknown[],
): ModelToolChoice | undefined {
  if (
    state.maxTurnsWrapUpActive === true &&
    !state.maxTurnsWrapUpRescueActive &&
    tools.length > 0
  ) {
    return "none";
  }
  return undefined;
}

/**
 * 若模型在 maxTurns 收口步无视 toolChoice="none" 仍返回 0 字正文 + 幻觉工具调用，
 * 安排最多 1 次剥离工具（tools=[]）的纯文本抢救重试，避免白丢前面所有轮次的调查成果。
 */
function scheduleMaxTurnsWrapUpTextRescue(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): boolean {
  if (state.maxTurnsWrapUpActive !== true || state.maxTurnsWrapUpRescueAttempted) {
    return false;
  }
  state.maxTurnsWrapUpRescueAttempted = true;
  state.maxTurnsWrapUpRescueActive = true;
  runtime.logger?.warn(
    "Retrying maxTurns wrap-up with tools stripped after empty hallucinated tool calls",
    {
      event: "subagent.max_turns.wrapup_rescue_scheduled",
      module: "core.runtime",
      maxTurns: runtime.config.maxTurns,
      budgetedModelStepCount: state.budgetedModelStepCount ?? 0,
    },
  );
  appendTurnRequestEntries(state.turnRequestState, [
    {
      ...createRuntimeUserEntry(MAX_TURNS_WRAPUP_RESCUE_PROMPT),
      queryScope: "output_token_continuation",
    },
  ]);
  return true;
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

/** 收口终态分发：0 字幻觉调用优先触发 1 次纯文本抢救；否则在正文为空时填充兜底文本。 */
export function resolveMaxTurnsWrapUpDisposition(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  input: {
    maxTurnsTerminal: boolean;
    hasActiveContinuation: boolean;
    hallucinatedToolsDropped: boolean;
    responseLength: number;
  },
): "rescue" | "none" {
  if (!input.maxTurnsTerminal || input.hasActiveContinuation) return "none";
  if (
    input.hallucinatedToolsDropped &&
    input.responseLength === 0 &&
    scheduleMaxTurnsWrapUpTextRescue(runtime, state)
  ) {
    return "rescue";
  }
  if (input.hallucinatedToolsDropped || input.responseLength === 0) {
    ensureMaxTurnsWrapUpFallbackText(runtime, state);
  }
  return "none";
}

function ensureMaxTurnsWrapUpFallbackText(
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
