import { CoreErrorType, traceContextToLogContext, type TraceContext } from "../deps.js";
import { isTurnCancellationError } from "../helpers/index.js";
import type { AgentRuntimeInternal } from "../internal.js";

export const BACKGROUND_TURN_TRANSIENT_RETRY_DELAYS_MS = [2_000, 8_000] as const;
// 原因：lemon-codex 发后断流会建立 30s unconfirmed 保护窗，第 1 次 5s 清理瞬时竞态、第 2 次 32s 越过保护窗恢复。
export const BACKGROUND_TURN_CONFLICT_RETRY_DELAYS_MS = [5_000, 32_000] as const;

export type BackgroundTurnRetryKind = "none" | "transient" | "conflict";
export type BackgroundTurnRetryOutcome = "completed" | "preempted";
export type BackgroundTurnSleepFn = (delayMs: number, signal: AbortSignal) => Promise<void>;

const EMPTY_ASSISTANT_CONTENT_FALLBACK = "(no content)";

const TERMINAL_REASONS = new Set(["cancelled", "auth_failed", "context_exceeded"]);
const TERMINAL_ERROR_CODES = new Set([
  "model_request_auth_missing",
  "provider_not_configured",
  "model_not_found",
  "model_context_exceeded",
  "model_request_cancelled",
  "execution_failover_target_blocked",
]);
const TERMINAL_STATUS_CODES = new Set([400, 401, 402, 403, 404, 422]);
const NON_REPLAYABLE_ROUTING_CODES = new Set([
  "attempt-expired",
  "attempt-already-dispatched",
  "dispatch-uncertain",
]);
const CONFLICT_CODES = new Set([
  "continuation_conflict",
  "OAUTH_AGY_TOOL_CONTINUATION_UNAVAILABLE",
]);
const TRANSIENT_REASONS = new Set([
  "network_error",
  "timeout",
  "stale_connection",
  "proxy_error",
  "tls_error",
  "stream_idle_timeout",
  "provider_overloaded",
  "server_error",
  "rate_limited",
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : undefined;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function* walkErrorRecords(error: unknown): Generator<Record<string, unknown>> {
  let current = error;
  const seen = new WeakSet<object>();
  for (let depth = 0; depth <= 6; depth += 1) {
    const record = asRecord(current);
    if (!record || seen.has(record)) return;
    seen.add(record);
    yield record;
    current = record.cause;
  }
}

/**
 * 根因：后台任务通知（如工作流 escalate 提问、子代理完成通知）和子代理回复的独立执行轮
 * 在遭遇瞬态 5xx / 网络闪断 / 409 continuation_conflict 后直接丢弃，会导致工作流无超时
 * escalate 永久挂起。
 * 修复依据：仅基于结构化错误字段（绝不正则匹配文案）识别瞬态上游故障与 409 冲突，
 * 严格排除取消、鉴权、超上下文、非法请求与终止型限额错误。
 */
export function classifyBackgroundTurnRetry(
  error: unknown,
  abortSignal?: AbortSignal,
): BackgroundTurnRetryKind {
  if (abortSignal?.aborted || isTurnCancellationError(error, abortSignal)) return "none";

  let sawConflict = false;
  let sawTransient = false;
  let sawInvalidRequest = false;
  let sawTerminalRateLimit = false;

  for (const record of walkErrorRecords(error)) {
    const context = asRecord(record.context);
    const type = readString(record.type);
    const reason = readString(record.reason) ?? readString(context?.reason);
    const code = readString(record.code) ?? readString(context?.code);
    const providerErrorCode =
      readString(record.providerErrorCode) ??
      readString(record.providerCode) ??
      readString(context?.providerErrorCode) ??
      readString(context?.providerCode);
    const statusCode = readNumber(record.statusCode) ?? readNumber(context?.statusCode);
    const retryable =
      typeof record.retryable === "boolean"
        ? record.retryable
        : typeof context?.retryable === "boolean"
          ? context.retryable
          : undefined;

    if (
      type === CoreErrorType.TurnCancelled ||
      type === CoreErrorType.Cancelled ||
      type === CoreErrorType.ConfigurationError ||
      type === CoreErrorType.PermissionDenied ||
      type === CoreErrorType.InvalidInput ||
      type === CoreErrorType.ModelContextExceeded
    ) {
      return "none";
    }
    if (reason && TERMINAL_REASONS.has(reason)) return "none";
    if (code && TERMINAL_ERROR_CODES.has(code)) return "none";
    if (statusCode !== undefined && TERMINAL_STATUS_CODES.has(statusCode)) return "none";

    // 重开整轮也会重新派发；票据重取只归 Runner，不能把路由终态当成续接冲突。
    const routing = asRecord(record.routing) ?? asRecord(context?.routing);
    const routingCode = readString(routing?.code);
    if (
      routing?.dispatch === "uncertain" ||
      (routingCode && NON_REPLAYABLE_ROUTING_CODES.has(routingCode)) ||
      (code && NON_REPLAYABLE_ROUTING_CODES.has(code)) ||
      (providerErrorCode && NON_REPLAYABLE_ROUTING_CODES.has(providerErrorCode)) ||
      (routing && (statusCode === 409 || retryable === false))
    ) {
      return "none";
    }
    if (
      (code && CONFLICT_CODES.has(code)) ||
      (providerErrorCode && CONFLICT_CODES.has(providerErrorCode))
    ) {
      sawConflict = true;
      continue;
    }

    if (reason === "rate_limited" && retryable === false) {
      sawTerminalRateLimit = true;
      continue;
    }
    if (statusCode === 409 || reason === "invalid_request") {
      sawInvalidRequest = true;
      continue;
    }
    if (
      (reason && TRANSIENT_REASONS.has(reason)) ||
      statusCode === 408 ||
      statusCode === 429 ||
      (statusCode !== undefined && statusCode >= 500) ||
      type === CoreErrorType.ModelTimeout ||
      (type === CoreErrorType.ModelRateLimited && retryable !== false) ||
      (retryable === true && type === CoreErrorType.ModelError)
    ) {
      sawTransient = true;
    }
  }

  if (sawConflict) return "conflict";
  if (sawTerminalRateLimit || sawInvalidRequest) return "none";
  return sawTransient ? "transient" : "none";
}

export function hasPreemptingUserRuntimeWork(runtime: AgentRuntimeInternal): boolean {
  if (runtime.foregroundPromotionLease !== undefined) return true;
  const snapshot = runtime.runtimeCommandQueue?.snapshot?.();
  if (!snapshot) return false;
  return snapshot.some(
    (command) => command.mode === "prompt" || command.mode === "control-only-turn",
  );
}

function hasCommittedTerminalAssistantReply(runtime: AgentRuntimeInternal): boolean {
  const entries = runtime.messageHistory?.borrowReadOnlyRuntimeEntries?.();
  if (!entries?.length) return false;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (!entry || entry.kind === "attachment") continue;
    const message = entry.message;
    if (message.role !== "assistant") return false;
    if (Array.isArray(message.toolCalls) && message.toolCalls.length > 0) return false;
    if (typeof message.content === "string") {
      const trimmed = message.content.trim();
      return trimmed.length > 0 && trimmed !== EMPTY_ASSISTANT_CONTENT_FALLBACK;
    }
    if (Array.isArray(message.content)) {
      return message.content.some(
        (block) =>
          block.type === "text" &&
          block.text.trim().length > 0 &&
          block.text.trim() !== EMPTY_ASSISTANT_CONTENT_FALLBACK,
      );
    }
    return false;
  }
  return false;
}

async function waitForBackgroundTurnRetry(
  runtime: AgentRuntimeInternal,
  options: {
    abortSignal: AbortSignal;
    delayMs: number;
    sleep?: BackgroundTurnSleepFn;
  },
): Promise<"ready" | "aborted" | "preempted"> {
  if (options.abortSignal.aborted || runtime.shuttingDown) return "aborted";
  if (hasPreemptingUserRuntimeWork(runtime)) return "preempted";

  const waitController = new AbortController();
  let outcome: "ready" | "aborted" | "preempted" = "ready";
  const onParentAbort = () => {
    outcome = "aborted";
    waitController.abort();
  };
  options.abortSignal.addEventListener("abort", onParentAbort, { once: true });
  const unsubscribeQueue = runtime.runtimeCommandQueue?.subscribe?.((command) => {
    if (command.mode === "prompt" || command.mode === "control-only-turn") {
      outcome = "preempted";
      waitController.abort();
    }
  });

  try {
    if (hasPreemptingUserRuntimeWork(runtime)) return "preempted";
    if (options.sleep) {
      try {
        await options.sleep(options.delayMs, waitController.signal);
      } catch (sleepError) {
        if (outcome !== "ready") return outcome;
        if (options.abortSignal.aborted || runtime.shuttingDown) return "aborted";
        throw sleepError;
      }
    } else {
      await new Promise<void>((resolve) => {
        if (waitController.signal.aborted) {
          resolve();
          return;
        }
        const onWaitAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          waitController.signal.removeEventListener("abort", onWaitAbort);
          resolve();
        }, options.delayMs);
        timer.unref?.();
        waitController.signal.addEventListener("abort", onWaitAbort, { once: true });
      });
    }
  } finally {
    options.abortSignal.removeEventListener("abort", onParentAbort);
    unsubscribeQueue?.();
  }

  if (outcome !== "ready") return outcome;
  if (options.abortSignal.aborted || runtime.shuttingDown) return "aborted";
  if (hasPreemptingUserRuntimeWork(runtime)) return "preempted";
  return "ready";
}

export async function executeBackgroundTurnWithRetry(
  runtime: AgentRuntimeInternal,
  options: {
    abortSignal: AbortSignal;
    canRetry: () => boolean;
    executeAttempt: (attempt: number) => Promise<void>;
    logContext: Record<string, unknown>;
    logEventPrefix: "background_task.notification" | "subagent.response";
    sleep?: BackgroundTurnSleepFn;
    traceContext: TraceContext;
  },
): Promise<BackgroundTurnRetryOutcome> {
  let retryIndex = 0;
  while (true) {
    try {
      await options.executeAttempt(retryIndex);
      return "completed";
    } catch (error) {
      const retryKind = classifyBackgroundTurnRetry(error, options.abortSignal);
      const schedule =
        retryKind === "conflict"
          ? BACKGROUND_TURN_CONFLICT_RETRY_DELAYS_MS
          : retryKind === "transient"
            ? BACKGROUND_TURN_TRANSIENT_RETRY_DELAYS_MS
            : undefined;
      if (
        !schedule ||
        retryIndex >= schedule.length ||
        !options.canRetry() ||
        runtime.shuttingDown ||
        options.abortSignal.aborted ||
        hasCommittedTerminalAssistantReply(runtime)
      ) {
        throw error;
      }
      if (hasPreemptingUserRuntimeWork(runtime)) {
        runtime.logger?.info?.("Preempted background turn retry in favor of pending user command", {
          ...traceContextToLogContext(options.traceContext),
          ...options.logContext,
          event: `${options.logEventPrefix}.retry_preempted`,
          module: "core.runtime",
          retryAttempt: retryIndex + 1,
          retryKind,
        });
        return "preempted";
      }

      const delayMs = schedule[retryIndex]!;
      retryIndex += 1;
      runtime.logger?.warn("Background turn failed transiently; scheduling bounded retry", {
        ...traceContextToLogContext(options.traceContext),
        ...options.logContext,
        delayMs,
        event: `${options.logEventPrefix}.retry_scheduled`,
        maxRetries: schedule.length,
        module: "core.runtime",
        retryAttempt: retryIndex,
        retryKind,
      });

      const waitOutcome = await waitForBackgroundTurnRetry(runtime, {
        abortSignal: options.abortSignal,
        delayMs,
        sleep: options.sleep,
      });
      if (waitOutcome === "preempted") {
        runtime.logger?.info?.("Cancelled background turn retry backoff for pending user command", {
          ...traceContextToLogContext(options.traceContext),
          ...options.logContext,
          event: `${options.logEventPrefix}.retry_preempted`,
          module: "core.runtime",
          retryAttempt: retryIndex,
          retryKind,
        });
        return "preempted";
      }
      if (waitOutcome === "aborted" || !options.canRetry()) {
        throw error;
      }
    }
  }
}
