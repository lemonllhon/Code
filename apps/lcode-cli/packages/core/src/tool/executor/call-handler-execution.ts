import {
  CoreErrorType,
  createCoreError,
  traceContextToLogContext,
  type Model,
  type SessionEvent,
  type SkillTelemetryMetadata,
  type ToolExecutionSpanWriter,
  type TraceContext,
  type TurnId,
} from "@lcode/contracts";
import {
  OFFICIAL_CUA_FRAME_MODEL_CONTENT_PROTECTION,
  attestOfficialCuaFrameContent,
} from "@lcode/lcode-cua/frame-contract";
import type { HookRunResult } from "../../hooks/types.js";
import type { ExecutableToolCall, ToolEntry, ToolExecutionResult } from "../types.js";
import type { BackgroundTaskTracker } from "./background-tasks.js";
import { createToolHandlerFailureError, isToolHandlerFailure } from "./errors.js";
import { emitToolCallResult, emitToolCallStarted } from "./events.js";
import { runPostToolUseFailureHooks, runPostToolUseHooks } from "./hook-flow.js";
import { resolveToolCallCapabilityFlags } from "./permission-capability.js";
import { createMcpToolDisplay, createToolResultDisplay } from "./result-display.js";
import { appendHookAdditionalContexts, serializeOutput } from "./result-serialization.js";
import {
  ToolDeadline,
  executeWithTimeout,
  linkAbortSignal,
  observeToolAdmissionClock,
  resolveTimeoutMs,
} from "./timeout.js";
import { withTerminalToolTurnStop } from "./turn-control.js";
import { mergeToolExecutionTelemetry, readToolExecutionTelemetry } from "../handlers/tool-perf.js";
import { bashCommandOutcomeForLog } from "../handlers/bash-model-content.js";
import type { ToolExecuteOptions, ToolExecutorDeps } from "./types.js";
import { validateOutput } from "./validation.js";
import { errorCategoryForToolError, resolveModelOutputEntry } from "./call-result-policy.js";
import { createToolExecutionContext } from "./call-execution-context.js";
import {
  acquireAuthorizedToolResources,
  type ToolAuthorization,
} from "./permission-execution-admission.js";

import { finishHandlerFailure } from "./call-handler-failure.js";

export interface ToolHandlerExecutionInput {
  deps: ToolExecutorDeps;
  backgroundTasks: BackgroundTaskTracker;
  canonicalToolCall: ExecutableToolCall;
  totalStartedAt: number;
  options: ToolExecuteOptions | undefined;
  telemetry: ToolExecutionSpanWriter | undefined;
  entry: ToolEntry;
  model: Model | undefined;
  traceContext: TraceContext;
  traceId: TraceContext["traceId"];
  turnId: TurnId | undefined;
  executionInput: unknown;
  preToolHookResult: HookRunResult;
  permissionWaitMs: number | undefined;
  permissionState: string;
  authorize: () => Promise<ToolAuthorization>;
}

export async function executeAdmittedToolHandler(
  input: ToolHandlerExecutionInput,
): Promise<ToolExecutionResult> {
  const {
    deps,
    backgroundTasks,
    canonicalToolCall,
    totalStartedAt,
    options,
    telemetry,
    entry,
    model,
    traceContext,
    traceId,
    turnId,
    preToolHookResult,
  } = input;
  let { executionInput, permissionWaitMs } = input;
  let startTime = Date.now();
  const executionAbortController = new AbortController();
  const unlinkParentAbort = linkAbortSignal(options?.signal, executionAbortController);
  let releaseExecution: (() => void) | undefined;
  let handlerStarted = false;
  const timeoutMs = resolveTimeoutMs(entry, executionInput, deps.defaultTimeoutMs, {
    model,
  });
  // 可暂停的 deadline：本次调用内部的模型请求在准入闸门前排队时暂停计时。排队的两端
  // 以本 toolCallId 的 ModelNetworkStatus 会话事件到达，所以在事件出口拦一层即可，handler 无感。
  let deadline = new ToolDeadline(timeoutMs);
  const emitEvent =
    deps.emitEvent === undefined
      ? undefined
      : async (event: SessionEvent): Promise<void> => {
          observeToolAdmissionClock(event, canonicalToolCall.id, deadline);
          await deps.emitEvent(event);
        };
  let fileMutation: ToolExecutionResult["fileMutation"];
  let readFileStateMetadata: ToolExecutionResult["readFileStateMetadata"];
  let readFileStateInvalidation: ToolExecutionResult["readFileStateInvalidation"];
  let capabilityDiscovery: ToolExecutionResult["capabilityDiscovery"];
  let failureStage: "handler" | "serialize" | "post_hook" = "handler";
  let skillTelemetryMetadata: SkillTelemetryMetadata | undefined;
  let failureHookInvoked = false;

  try {
    // 准入早于 started 事件；handler 超时返回后仍可能在清理，锁必须由真实 handler 的 finally 释放。
    let executorWaitMs = 0,
      operationWaitMs = 0;
    const admission = await acquireAuthorizedToolResources({
      deps,
      initial: {
        allowed: true,
        executionInput,
        permissionWaitMs,
        permissionState: input.permissionState,
      },
      authorize: input.authorize,
      signal: executionAbortController.signal,
      acquire: async (toolInput) => {
        const started = Date.now();
        const executionRelease = await deps.executionPermits.acquire(
          executionAbortController.signal,
          options?.maxConcurrency,
        );
        executorWaitMs += Date.now() - started;
        const operationStartedAt = Date.now();
        try {
          const operationRelease = await deps.toolOperationAdmission?.acquire({
            toolName: canonicalToolCall.name,
            toolInput,
            ...resolveToolCallCapabilityFlags(deps, entry, toolInput),
            workingDirectory: deps.getWorkingDirectory(),
            workspaceRoot: deps.getWorkspaceRoot(),
            signal: executionAbortController.signal,
          });
          operationWaitMs += Date.now() - operationStartedAt;
          return () => {
            try {
              operationRelease?.();
            } finally {
              executionRelease();
            }
          };
        } catch (error) {
          executionRelease();
          throw error;
        }
      },
    });
    if (!admission.allowed) return admission.result;
    releaseExecution = admission.release;
    executionInput = admission.executionInput;
    permissionWaitMs = admission.permissionWaitMs;
    deadline = new ToolDeadline(
      resolveTimeoutMs(entry, executionInput, deps.defaultTimeoutMs, { model }),
    );
    const capability = resolveToolCallCapabilityFlags(deps, entry, executionInput);
    if (executionAbortController.signal.aborted) throw executionAbortController.signal.reason;
    startTime = Date.now();
    // 只有取得执行资源后才写 running，批次入队不等于 handler 已开始。
    await options?.onToolStart?.(canonicalToolCall.id);
    if (executionAbortController.signal.aborted) throw executionAbortController.signal.reason;
    await emitToolCallStarted(
      deps,
      canonicalToolCall,
      traceContext,
      turnId,
      Date.now(),
      createMcpToolDisplay(entry.metadata.mcpPresentation),
      capability,
    );
    deps.logger?.info("Tool call started", {
      ...traceContextToLogContext(traceContext),
      event: "tool.call.started",
      module: "core.tool.executor",
      status: "started",
      toolCallId: canonicalToolCall.id,
      toolName: canonicalToolCall.name,
      executorWaitMs,
      operationWaitMs,
    });
    // 权限或资源等待期间注册表可能更换；已经等待过审批也不能执行旧请求未绑定的新处理器。
    const exposureFailure = options?.capabilityRequest?.admit(canonicalToolCall.name);
    if (exposureFailure)
      throw createCoreError(
        CoreErrorType.ToolNotFound,
        "Tool registration is no longer valid for this request.",
        { recoverable: true, context: { reason: exposureFailure } },
      );
    const context = createToolExecutionContext({
      deps,
      canonicalToolCall,
      traceContext,
      traceId,
      turnId,
      abortSignal: executionAbortController.signal,
      emitEvent,
      telemetry,
      options,
      recordFileMutation: (mutation) => {
        fileMutation = mutation;
      },
      recordReadFileStateMetadata: (metadata) => {
        readFileStateMetadata = metadata;
      },
      recordReadFileStateInvalidation: (metadata) => {
        if (canonicalToolCall.name === "Edit") readFileStateInvalidation = metadata;
      },
      recordCapabilityDiscovery: (hint) => {
        if (canonicalToolCall.name === "ToolSearch") capabilityDiscovery = hint;
      },
      recordSkillTelemetryMetadata: (metadata) => {
        skillTelemetryMetadata = metadata;
      },
    });

    let bashReadCandidates: Array<(text: string) => void> | undefined;
    if (canonicalToolCall.name === "Bash")
      context.onBashContentDelivery = (commit) => {
        (bashReadCandidates ??= []).push(commit);
      };
    const output = await executeWithTimeout(
      async (input, context) => {
        handlerStarted = true;
        try {
          return await entry.handler(input, context);
        } finally {
          releaseExecution?.();
          releaseExecution = undefined;
        }
      },
      executionInput,
      context,
      deadline,
      executionAbortController,
      entry,
    );
    const durationMs = Date.now() - startTime;
    if (isToolHandlerFailure(output)) {
      // handler 用返回值表达可预期业务失败；这里只转换到既有异常控制流，
      // 继续复用原来的 failure hook、事件和日志，不引入第二套执行生命周期。
      throw createToolHandlerFailureError(canonicalToolCall, output);
    }
    validateOutput(output, entry);
    const outputError = entry.outputError?.(output);
    // node_repl 同时承载 Browser Use 与 CUA，不能在注册时把整个 server 标成 official。
    // CUA SDK 结果带 producer integrity metadata 时，才为本次序列化临时打开原子帧保护；
    // 否则通用 resultBudget 会截断/重排 image_ref，或非 authority 路径会把引用剥掉。
    const modelOutputEntry = resolveModelOutputEntry(entry, output, executionInput);
    failureStage = "serialize";
    let serialization = await serializeOutput(
      deps,
      output,
      modelOutputEntry,
      traceContext,
      canonicalToolCall.id,
      executionAbortController.signal,
    );
    failureStage = "post_hook";
    let postToolHookResult: HookRunResult;
    if (outputError) {
      // 失败 Hook 自身异常也不能再次触发同一 Hook，避免重复副作用与丢失终态。
      failureHookInvoked = true;
      postToolHookResult = await runPostToolUseFailureHooks(
        deps,
        canonicalToolCall,
        executionInput,
        createCoreError(CoreErrorType.ToolExecutionFailed, outputError.message, {
          recoverable: true,
        }),
        traceContext,
        options?.signal,
      );
    } else {
      postToolHookResult = await runPostToolUseHooks(
        deps,
        canonicalToolCall,
        executionInput,
        output,
        serialization.artifactPath,
        traceContext,
        options?.signal,
      );
    }
    serialization = appendHookAdditionalContexts(
      serialization,
      [...preToolHookResult.additionalContexts, ...postToolHookResult.additionalContexts],
      modelOutputEntry,
    );
    const display = createToolResultDisplay(canonicalToolCall.name, output, {
      mcp: entry.metadata.mcpPresentation,
      officialCua: entry.modelContentProtection === OFFICIAL_CUA_FRAME_MODEL_CONTENT_PROTECTION,
    });
    const perf = mergeToolExecutionTelemetry(readToolExecutionTelemetry(output), {
      permissionWaitMs,
      // totalMs 是用户感知的工具生命周期：registry lookup、校验、Hook、权限等待、
      // handler、序列化与 PostToolUse。durationMs 继续只表示 handler 主执行段。
      totalMs: Date.now() - totalStartedAt,
    });

    const finalModelContent = serialization.modelContent ?? serialization.content;
    const modelContentProtection = modelOutputEntry.modelContentProtection
      ? attestOfficialCuaFrameContent(finalModelContent, modelOutputEntry.modelContentProtection)
      : undefined;
    if (
      modelOutputEntry.modelContentProtection &&
      Array.isArray(finalModelContent) &&
      finalModelContent.some((block) => block.type === "image") &&
      !modelContentProtection
    ) {
      throw createCoreError(
        CoreErrorType.ToolExecutionFailed,
        "Official CUA frame failed final model-content attestation",
        { recoverable: true },
      );
    }

    const result: ToolExecutionResult = withTerminalToolTurnStop(
      {
        toolCallId: canonicalToolCall.id,
        toolName: canonicalToolCall.name,
        success: !outputError,
        ...(outputError ? { error: outputError } : {}),
        output,
        display,
        modelContent: finalModelContent,
        ...(fileMutation ? { fileMutation } : {}),
        ...(readFileStateMetadata ? { readFileStateMetadata } : {}),
        ...(capabilityDiscovery ? { capabilityDiscovery } : {}),
        performance: perf,
        serialization,
        durationMs,
        startedAt: new Date(startTime),
        completedAt: new Date(),
      },
      { entry },
    );

    await emitToolCallResult(
      deps,
      canonicalToolCall,
      traceContext,
      turnId,
      serialization,
      durationMs,
      display,
      perf,
      skillTelemetryMetadata,
      output,
      outputError,
    );

    if (!outputError)
      await backgroundTasks.trackBackgroundTask(canonicalToolCall, output, traceContext, turnId);

    deps.logger?.[outputError ? "warn" : "info"](
      outputError ? "Tool call returned failure" : "Tool call completed",
      {
        ...traceContextToLogContext(traceContext),
        durationMs,
        event: outputError ? "tool.call.failed" : "tool.call.completed",
        module: "core.tool.executor",
        status: outputError ? "failed" : "completed",
        toolCallId: canonicalToolCall.id,
        toolName: canonicalToolCall.name,
        // 正常返回结果只代表工具交付完成，命令退出码可能非零；两种状态需要同时记录。
        ...(canonicalToolCall.name === "Bash" ? bashCommandOutcomeForLog(output) : {}),
      },
    );

    telemetry?.setOutputBytes(serialization.returnedBytes);
    telemetry?.setOutputTruncated(serialization.truncated);
    if (outputError)
      telemetry?.finishFailed(
        "handler",
        errorCategoryForToolError(outputError.type),
        new Error(outputError.message),
      );
    else telemetry?.finishCompleted();
    if (
      bashReadCandidates &&
      !outputError &&
      !serialization.truncated &&
      typeof finalModelContent === "string"
    ) {
      for (const commit of bashReadCandidates) commit(finalModelContent);
    }
    return result;
  } catch (error) {
    return finishHandlerFailure({
      deps,
      canonicalToolCall,
      executionInput,
      error,
      traceContext,
      turnId,
      signal: options?.signal,
      startTime,
      preToolHookResult,
      skillTelemetryMetadata,
      telemetry,
      failureStage,
      failureHookInvoked,
      readFileStateInvalidation,
    });
  } finally {
    if (!handlerStarted) {
      releaseExecution?.();
    }
    unlinkParentAbort();
  }
}
