import { DIRECTORY_INSTRUCTIONS_DEFERRED_MESSAGE } from "@lcode/shared/instruction-file-contract";
import {
  CoreErrorType,
  createCoreError,
  type AgentTelemetryErrorCategory,
  type ToolExecutionSpanWriter,
  type TraceContext,
} from "@lcode/contracts";
import { OFFICIAL_CUA_FRAME_MODEL_CONTENT_PROTECTION } from "@lcode/lcode-cua/frame-contract";
import { hasOfficialCuaFrameAuthority } from "../../mcp/image-normalization.js";
import { verificationModelOutputEntry } from "../handlers/bash-verification-output.js";
import type { ExecutableToolCall, ToolEntry, ToolExecutionResult } from "../types.js";
import { PROJECT_NATIVE_TOOLS } from "../project-routing.js";
import { createErrorResult } from "./errors.js";
import { emitToolCallError } from "./events.js";
import type { ToolExecutorDeps, ToolExecuteOptions } from "./types.js";
import { formatHookAdditionalContexts } from "./hook-flow.js";

export async function deferForDirectoryInstructions(
  deps: ToolExecutorDeps,
  toolCall: ExecutableToolCall,
  input: unknown,
  trace: TraceContext,
  signal?: AbortSignal,
  telemetry?: ToolExecutionSpanWriter,
  request?: ToolExecuteOptions["capabilityRequest"],
): Promise<ToolExecutionResult | undefined> {
  if (!PROJECT_NATIVE_TOOLS.has(toolCall.name)) return;
  if (
    request?.allowFile &&
    !(await request.allowFile({
      name: toolCall.name,
      input,
      trace,
      signal,
      fs: deps.fileSystemPort,
      workspaceRoot: deps.getWorkspaceRoot(),
      workingDirectory: deps.getWorkingDirectory(),
    }))
  ) {
    const result = createErrorResult(
      toolCall,
      createCoreError(
        CoreErrorType.PermissionDenied,
        "File target is outside this command's allowed scope.",
        { recoverable: true },
      ),
    );
    await emitToolCallError(deps, toolCall.id, trace, trace.turnId ?? deps.turnId, result.error);
    telemetry?.finishDenied("policy_denied");
    return result;
  }
  if (!deps.prepareDirectoryInstructions) return;
  const deferred = await deps.prepareDirectoryInstructions(
    toolCall.name,
    input,
    deps.directoryInstructionTarget,
    deps.getWorkingDirectory?.(),
    trace,
    signal,
  );
  if (!deferred) return;
  // 首次接触的规则必须进入下一次模型请求；同批并行调用不能借用尚未发送的规则跳过检查。
  const result = createErrorResult(
    toolCall,
    createCoreError(
      CoreErrorType.DirectoryInstructionsDeferred,
      DIRECTORY_INSTRUCTIONS_DEFERRED_MESSAGE,
      { recoverable: true },
    ),
  );
  await emitToolCallError(deps, toolCall.id, trace, trace.turnId ?? deps.turnId, result.error);
  telemetry?.finishFailed("validation", "configuration", result.error);
  return result;
}

export function resolveModelOutputEntry(
  entry: ToolEntry,
  output: unknown,
  input: unknown,
): ToolEntry {
  const isSharedNodeRepl =
    entry.metadata.name === "mcp__node_repl__js" ||
    entry.metadata.mcpPresentation?.serverName === "node_repl";
  if (
    entry.modelContentProtection === OFFICIAL_CUA_FRAME_MODEL_CONTENT_PROTECTION ||
    !isSharedNodeRepl ||
    !hasOfficialCuaFrameAuthority(output)
  ) {
    return verificationModelOutputEntry(entry, input, output) ?? entry;
  }
  return {
    ...entry,
    modelContentProtection: OFFICIAL_CUA_FRAME_MODEL_CONTENT_PROTECTION,
    resultBudget: {
      ...entry.resultBudget,
      maxInlineBytes: Math.max(entry.resultBudget.maxInlineBytes, 256 * 1024),
      maxModelBytes: Math.max(entry.resultBudget.maxModelBytes, 256 * 1024),
      strategy: "truncate",
      preview: { direction: "head" },
    },
  };
}

export function errorCategoryForToolError(type: string | undefined): AgentTelemetryErrorCategory {
  switch (type) {
    case CoreErrorType.ConfigurationError:
    case CoreErrorType.ToolNotFound:
      return "configuration";
    case CoreErrorType.PermissionDenied:
    case CoreErrorType.PermissionEscalation:
    case CoreErrorType.PermissionTimeout:
      return "permission";
    case CoreErrorType.InvalidInput:
      return "parse";
    case CoreErrorType.ToolCancelled:
      return "cancelled";
    case CoreErrorType.ToolTimeout:
      return "timeout";
    default:
      return "internal";
  }
}

export function appendPreToolAdditionalContextsToErrorResult(
  result: ToolExecutionResult,
  additionalContexts: string[],
): ToolExecutionResult {
  if (result.success || !result.error || additionalContexts.length === 0) return result;

  // PreToolUse deny 和权限拒绝会在 handler 前提前返回，旧逻辑只在 handler 的
  // 成功/异常路径追加 context，导致 Hook 明明返回了 additionalContext，模型却看不到。
  const baseModelContent =
    typeof result.modelContent === "string" ? result.modelContent : result.error.message;
  return {
    ...result,
    modelContent: [baseModelContent, formatHookAdditionalContexts(additionalContexts)].join("\n\n"),
  };
}
