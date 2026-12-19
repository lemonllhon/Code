import {
  CoreErrorType,
  createCoreError,
  isCoreError,
  traceContextToLogContext,
  type TraceContext,
} from "@lcode/contracts";
import { sourceInputDiagnostic } from "../source-input-diagnostic.js";
import type { ExecutableToolCall, ToolEntry } from "../types.js";
import { createToolHandlerFailureError, isToolHandlerFailure } from "./errors.js";
import type { ToolExecutorDeps } from "./types.js";

/** 在 hook 和审批前，把工具声明的输入转换为唯一执行事实。 */
export async function resolveCallInput(
  deps: ToolExecutorDeps,
  entry: ToolEntry,
  call: ExecutableToolCall,
  input: unknown,
  trace: TraceContext,
  signal?: AbortSignal,
  orchestration?: import("../orchestration.js").OrchestrationController,
): Promise<{ input: unknown } | { error: Error; category: "parse" | "internal" | "cancelled" }> {
  try {
    const validation = entry.validateInput?.(input, {
      runtimeTaskRegistry: deps.runtimeTaskRegistry,
    });
    if (isToolHandlerFailure(validation)) {
      if (validation.sourceInputError) {
        deps.logger?.debug("Tool source input rejected before execution", {
          ...traceContextToLogContext(trace),
          event: "tool.input.source_rejected",
          module: "core.tool.executor",
          schemaStage: "executor.initial",
          toolCallId: call.id,
          toolName: call.name,
          ...sourceInputDiagnostic(entry, validation.sourceInputError),
        });
      }
      return { error: createToolHandlerFailureError(call, validation), category: "parse" };
    }
    if (!entry.resolveInput) return { input };
    const workingDirectory = deps.getWorkingDirectory?.();
    const resolution = await entry.resolveInput(input, {
      orchestration,
      toolCallId: call.id,
      workflowTemplateDirs: deps.workflowTemplateDirs,
      ...(workingDirectory === undefined ? {} : { workingDirectory }),
      runtimeTaskRegistry: deps.runtimeTaskRegistry,
      ...(deps.dynamicWorkflowRunPort === undefined
        ? {}
        : { dynamicWorkflowRunPort: deps.dynamicWorkflowRunPort }),
      ...(deps.modelCatalogPort === undefined ? {} : { modelCatalogPort: deps.modelCatalogPort }),
      sessionId: deps.sessionId,
    });
    return resolution.result
      ? { input: resolution.input }
      : { error: createToolHandlerFailureError(call, resolution), category: "parse" };
  } catch (cause) {
    // 读取前驱或目录失败曾直接拒绝整个并行批次。只把本次工具的准备异常转换为配对结果。
    if (signal?.aborted || (isCoreError(cause) && cause.type === CoreErrorType.ToolCancelled)) {
      return {
        error: createCoreError(CoreErrorType.ToolCancelled, "Tool execution cancelled"),
        category: "cancelled",
      };
    }
    const error = isCoreError(cause)
      ? cause
      : createCoreError(
          CoreErrorType.ToolExecutionFailed,
          cause instanceof Error ? cause.message : String(cause),
          { recoverable: true, cause: cause instanceof Error ? cause : undefined },
        );
    return { error, category: "internal" };
  }
}
