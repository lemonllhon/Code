import {
  CoreErrorType,
  traceContextToLogContext,
  type TraceContext,
  type LogContext,
  type TurnId,
  type SkillTelemetryMetadata,
  type ToolExecutionSpanWriter,
} from "@lcode/contracts";
import type { ExecutableToolCall, ToolExecutionResult } from "../types.js";
import type { ToolExecutorDeps } from "./types.js";
import type { HookRunResult } from "../../hooks/types.js";
import { createErrorResult, isToolHandlerFailureError } from "./errors.js";
import { runPostToolUseFailureHooks, formatHookAdditionalContexts } from "./hook-flow.js";
import { emitToolCallError } from "./events.js";
import { withAutomationCreateLimitTurnStop } from "./turn-control.js";
import { errorCategoryForToolError } from "./call-result-policy.js";

export async function finishHandlerFailure(input: {
  deps: ToolExecutorDeps;
  canonicalToolCall: ExecutableToolCall;
  executionInput: unknown;
  error: unknown;
  traceContext: TraceContext;
  turnId: TurnId | undefined;
  signal: AbortSignal | undefined;
  startTime: number;
  preToolHookResult: HookRunResult;
  skillTelemetryMetadata: SkillTelemetryMetadata | undefined;
  telemetry: ToolExecutionSpanWriter | undefined;
  failureStage: "handler" | "serialize" | "post_hook";
  failureHookInvoked: boolean;
  readFileStateInvalidation?: ToolExecutionResult["readFileStateInvalidation"];
}): Promise<ToolExecutionResult> {
  const {
    deps,
    canonicalToolCall,
    executionInput,
    error,
    traceContext,
    turnId,
    signal,
    startTime,
    preToolHookResult,
    skillTelemetryMetadata,
    telemetry,
    failureStage,
  } = input;
  const durationMs = Date.now() - startTime;
  const failureHookResult = input.failureHookInvoked
    ? { additionalContexts: [] }
    : await runPostToolUseFailureHooks(
        deps,
        canonicalToolCall,
        executionInput,
        error,
        traceContext,
        signal,
      );
  let result = createErrorResult(
    canonicalToolCall,
    error instanceof Error ? error : new Error(String(error)),
    durationMs,
  );
  const baseModelContent = result.error
    ? isToolHandlerFailureError(error) && typeof result.modelContent === "string"
      ? result.modelContent
      : result.error.message
    : undefined;
  if (failureHookResult.additionalContexts.length > 0 && baseModelContent) {
    result.modelContent = [
      baseModelContent,
      formatHookAdditionalContexts([
        ...preToolHookResult.additionalContexts,
        ...failureHookResult.additionalContexts,
      ]),
    ].join("\n\n");
  } else if (preToolHookResult.additionalContexts.length > 0 && baseModelContent) {
    result.modelContent = [
      baseModelContent,
      formatHookAdditionalContexts(preToolHookResult.additionalContexts),
    ].join("\n\n");
  }
  result = withAutomationCreateLimitTurnStop(result, {
    error,
    toolName: canonicalToolCall.name,
  });
  if (input.readFileStateInvalidation) {
    result.readFileStateInvalidation = input.readFileStateInvalidation;
  }

  // Skill 已解析成功后，serialize/post_hook 仍可能失败；错误事件也要保留
  // resolved metadata，否则失败的 Skill agent_step 无法归因到具体 skill。
  await emitToolCallError(
    deps,
    canonicalToolCall.id,
    traceContext,
    turnId,
    result.error,
    skillTelemetryMetadata,
  );

  const cancelled = result.error?.type === CoreErrorType.ToolCancelled;
  const logContext: LogContext = {
    ...traceContextToLogContext(traceContext),
    durationMs,
    event: cancelled ? "tool.call.cancelled" : "tool.call.failed",
    module: "core.tool.executor",
    status: cancelled ? "cancelled" : "failed",
    toolCallId: canonicalToolCall.id,
    toolName: canonicalToolCall.name,
    ...(result.error?.failureReason ? { reason: result.error.failureReason } : {}),
    ...(input.readFileStateInvalidation
      ? {
          readRecoveryReason: input.readFileStateInvalidation.reason,
          invalidatedReadEntries: input.readFileStateInvalidation.invalidatedEntries,
        }
      : {}),
  };
  // 主动停止是正常终态；旧路径虽然 telemetry 标为 cancelled，却统一写 error，
  // 将正常 WebFetch 取消误报为工具故障。超时也会 abort signal，故以实际错误类型裁决日志。
  if (cancelled) deps.logger?.info("Tool call cancelled", logContext);
  else
    deps.logger?.error(
      "Tool call failed",
      canonicalToolCall.name === "Agent"
        ? undefined
        : error instanceof Error
          ? error
          : new Error(String(error)),
      logContext,
    );

  if (signal?.aborted || result.error?.type === CoreErrorType.ToolCancelled) {
    telemetry?.finishCancelled("abort_signal");
  } else {
    telemetry?.finishFailed(
      failureStage,
      errorCategoryForToolError(result.error?.type),
      // 原始异常只交给 Telemetry 做受控脱敏；result.error 是面向业务协议重新包装后的错误，
      // 不能覆盖 Trace 中用于定位根因的 source message/type/code。
      error,
    );
  }
  return result;
}
