import {
  CoreErrorType,
  createChildTraceContext,
  createCoreError,
  createRootTraceContext,
  getCurrentTraceContext,
  traceContextToLogContext,
  type ToolExecutionSpanWriter,
} from "@lcode/contracts";
import {
  normalizeToolExecutionInput,
  prepareInitialToolExecutionInput,
} from "../input-normalization.js";
import type { ExecutableToolCall, ToolExecutionResult } from "../types.js";
import { BackgroundTaskTracker } from "./background-tasks.js";
import { createErrorResult, createPermissionErrorResult } from "./errors.js";
import { emitToolCallError } from "./events.js";
import { runPreToolUseHooks } from "./hook-flow.js";
import { resolveToolPermission } from "./permission-flow.js";
import { resolveRequestToolEntry } from "./permission-capability.js";
import { runToolCallWithTelemetry } from "./telemetry.js";
import { withPlanExitDeniedTurnStop, withWorkflowRefineDeniedFollowUp } from "./turn-control.js";
import type { ToolExecuteOptions, ToolExecutorDeps } from "./types.js";
import { validateInitialModelToolInput, validateInput } from "./validation.js";
import {
  appendPreToolAdditionalContextsToErrorResult,
  deferForDirectoryInstructions,
  errorCategoryForToolError,
} from "./call-result-policy.js";
import { executeAdmittedToolHandler } from "./call-handler-execution.js";
import { resolveCallInput } from "./call-input-resolution.js";
import { PROJECT_NATIVE_TOOLS } from "../project-routing.js";

export async function executeToolCall(
  deps: ToolExecutorDeps,
  backgroundTasks: BackgroundTaskTracker,
  toolCall: ExecutableToolCall,
  options?: ToolExecuteOptions,
): Promise<ToolExecutionResult> {
  const totalStartedAt = Date.now();
  const entry = isEmptyToolName(toolCall.name) ? undefined : deps.registry.get(toolCall.name);
  let canonicalToolCall =
    entry && toolCall.name !== entry.metadata.name
      ? { ...toolCall, name: entry.metadata.name }
      : toolCall;
  // 隐私与基数边界：未注册工具名来自模型输出，不能假定是受控枚举。
  // 业务错误仍保留真实名称供模型自修复，远端 Trace 统一落入固定 unknown 桶。
  const telemetryToolCall = entry ? canonicalToolCall : { ...toolCall, name: "unknown" };
  return runToolCallWithTelemetry(deps, telemetryToolCall, options, (telemetry) =>
    executeToolCallImpl(deps, backgroundTasks, toolCall, totalStartedAt, options, telemetry),
  );
}

async function executeToolCallImpl(
  deps: ToolExecutorDeps,
  backgroundTasks: BackgroundTaskTracker,
  toolCall: ExecutableToolCall,
  totalStartedAt: number,
  options?: ToolExecuteOptions,
  telemetry?: ToolExecutionSpanWriter,
): Promise<ToolExecutionResult> {
  const parentTraceContext =
    options?.traceContext ??
    getCurrentTraceContext() ??
    deps.traceContext ??
    createRootTraceContext({ sessionId: deps.sessionId, turnId: deps.turnId });
  const emptyToolName = isEmptyToolName(toolCall.name);
  const registeredEntry = emptyToolName ? undefined : deps.registry.get(toolCall.name);
  const model = options?.model ?? deps.model;
  const entry = resolveRequestToolEntry(registeredEntry, model, options);
  let canonicalToolCall =
    entry && toolCall.name !== entry.metadata.name
      ? { ...toolCall, name: entry.metadata.name }
      : toolCall;
  const traceContext = createChildTraceContext(parentTraceContext, {
    sessionId: deps.sessionId,
    turnId: deps.turnId,
    attributes: {
      toolCallId: canonicalToolCall.id,
      toolName: canonicalToolCall.name,
    },
  });
  const traceId = traceContext.traceId;
  const turnId = traceContext.turnId ?? deps.turnId;

  // 完整 registry 仍保留延迟能力，必须先按本请求快照校验；否则同批发现或别名可绕过展开边界。
  const exposureFailure = options?.capabilityRequest?.admit(toolCall.name, toolCall.input);
  if (exposureFailure) {
    const result = createErrorResult(
      toolCall,
      createCoreError(
        CoreErrorType.ToolNotFound,
        exposureFailure === "not_exposed"
          ? "Tool is not exposed in this request. Call ToolSearch first, then use the tool in the next model request."
          : exposureFailure === "not_registered"
            ? "Tool is not registered. Use a declared tool name or ToolSearch to discover available capabilities."
            : "Tool registration changed. Discover it again in the next model request.",
        { recoverable: true, context: { reason: exposureFailure } },
      ),
    );
    await emitToolCallError(deps, toolCall.id, traceContext, turnId, result.error);
    telemetry?.finishFailed("lookup", "configuration", result.error);
    return result;
  }

  if (!entry) {
    const disallowedError = emptyToolName
      ? undefined
      : deps.resolveDisallowedToolCallError?.(toolCall.name);
    if (disallowedError) {
      const result = createErrorResult(toolCall, disallowedError);
      await emitToolCallError(deps, toolCall.id, traceContext, turnId, result.error);
      telemetry?.finishFailed("lookup", "permission", result.error);
      return result;
    }
    const result = createErrorResult(
      toolCall,
      createCoreError(
        CoreErrorType.ToolNotFound,
        emptyToolName
          ? "Model returned an invalid tool call: tool name is empty."
          : `Tool not found: ${toolCall.name}`,
        {
          context: { toolCallId: toolCall.id, toolName: toolCall.name },
          recoverable: false,
        },
      ),
    );
    if (emptyToolName) {
      // 空名在 admission 阶段停止会让模型永远收不到配对结果。复用
      // registry-miss 生命周期，但 provider 内容严格保留模型返回的原始空白名称。
      result.modelContent = `<tool_use_error>Error: No such tool available: ${toolCall.name}</tool_use_error>`;
    }
    // registry miss 发生在 handler/ToolCallStarted 之前；旧代码只把失败
    // 返回给 provider，没有发布 ToolCallError，V4 tool row 因而永久停在 inputStreaming。
    await emitToolCallError(deps, toolCall.id, traceContext, turnId, result.error);
    deps.logger?.warn("Tool call rejected because the tool is not registered", {
      ...traceContextToLogContext(traceContext),
      event: "tool.call.not_found",
      module: "core.tool.executor",
      status: "failed",
      toolCallId: toolCall.id,
      toolName: toolCall.name,
    });
    telemetry?.finishFailed("lookup", "configuration", result.error);
    return result;
  }

  const mode = deps.getMode();

  if (options?.signal?.aborted) {
    const result = createErrorResult(
      canonicalToolCall,
      createCoreError(CoreErrorType.ToolCancelled, "Tool execution cancelled"),
    );
    telemetry?.finishCancelled("abort_signal");
    return result;
  }

  // 设备选择先于输入归一化、权限、hook 和 handler；权限窗和实际端口使用同一份目标事实。
  // MCP/扩展可声明同名业务字段；只有原生白名单拥有目录选择器，不能拦截或改写扩展输入。
  if (
    PROJECT_NATIVE_TOOLS.has(canonicalToolCall.name) &&
    canonicalToolCall.input &&
    typeof canonicalToolCall.input === "object" &&
    !Array.isArray(canonicalToolCall.input)
  ) {
    const { projectMemberId, ...nativeInput } = canonicalToolCall.input as Record<string, unknown>;
    try {
      const scope = deps.resolveProjectToolScope?.(
        canonicalToolCall.name,
        canonicalToolCall.input as Record<string, unknown>,
      );
      if (projectMemberId !== undefined && projectMemberId !== null && !scope)
        throw new Error("Target folder routing is unavailable for this tool");
      if (scope) {
        deps = { ...deps, ...scope };
        backgroundTasks = new BackgroundTaskTracker(deps);
        canonicalToolCall = { ...canonicalToolCall, input: nativeInput };
      } else if (projectMemberId === null) {
        // strict provider 将可选参数补为 null；无项目的 CLI 也必须继续使用原端口，不能被新选择器阻断。
        canonicalToolCall = { ...canonicalToolCall, input: nativeInput };
      }
    } catch (error) {
      // 之前此早退只有工具结果、缺少关联诊断；只记受控能力事实，不记录路径或输入。
      deps.logger?.warn("Native tool project routing rejected", {
        ...traceContextToLogContext(traceContext),
        event: "tool.project_routing.rejected",
        module: "core.tool.executor",
        toolName: canonicalToolCall.name,
        toolCallId: canonicalToolCall.id,
        hasResolver: Boolean(deps.resolveProjectToolScope),
        hasExplicitSelector: projectMemberId !== undefined && projectMemberId !== null,
      });
      const result = createErrorResult(
        canonicalToolCall,
        createCoreError(
          CoreErrorType.ToolExecutionFailed,
          error instanceof Error ? error.message : String(error),
          { recoverable: true },
        ),
      );
      await emitToolCallError(deps, canonicalToolCall.id, traceContext, turnId, result.error);
      telemetry?.finishFailed("validation", "parse", result.error);
      return result;
    }
  }

  // 解析失败的 {} 只是安全占位；不得让 runtime schema 默认值/preprocess 将它接纳。
  const preparedInitialInput =
    canonicalToolCall.inputError === undefined
      ? prepareInitialToolExecutionInput({
          entry,
          input: canonicalToolCall.input,
          logger: deps.logger,
        })
      : { input: canonicalToolCall.input };
  let executionInput = preparedInitialInput.input;
  const initialInputValidation = validateInitialModelToolInput(
    executionInput,
    entry,
    preparedInitialInput.runtimeValidationIssues,
    canonicalToolCall.inputError,
  );
  if (initialInputValidation) {
    const result = createErrorResult(canonicalToolCall, initialInputValidation);
    // schema 失败与 registry miss 同属 handler/ToolCallStarted 之前的早退；旧代码
    // 只把失败回灌模型，没有发布 ToolCallError，V4 tool row 因而在整个 turn 里停在
    // inputStreaming（CreateWorkflow 卡持续显示「正在编写工作流」），模型重试后又叠一张。
    await emitToolCallError(deps, canonicalToolCall.id, traceContext, turnId, result.error);
    telemetry?.finishFailed("validation", "parse", result.error);
    return result;
  }

  if (entry.validateInput || entry.resolveInput) {
    const resolution = await resolveCallInput(
      deps,
      entry,
      canonicalToolCall,
      executionInput,
      traceContext,
      options?.signal,
      options?.orchestration,
    );
    if ("error" in resolution) {
      const result = createErrorResult(canonicalToolCall, resolution.error);
      await emitToolCallError(deps, canonicalToolCall.id, traceContext, turnId, result.error);
      if (resolution.category === "cancelled") telemetry?.finishCancelled("abort_signal");
      else telemetry?.finishFailed("validation", resolution.category, result.error);
      return result;
    }
    executionInput = resolution.input;
  }

  const checkDirectoryInstructions = () =>
    deferForDirectoryInstructions(
      deps,
      canonicalToolCall,
      executionInput,
      traceContext,
      options?.signal,
      telemetry,
      options?.capabilityRequest,
    );
  const initialRuleDeferral = await checkDirectoryInstructions();
  if (initialRuleDeferral) return initialRuleDeferral;

  const preToolHookResult = await runPreToolUseHooks(
    deps,
    canonicalToolCall,
    executionInput,
    entry,
    mode,
    traceContext,
    options?.signal,
  );
  if (preToolHookResult.permissionBehavior === "deny" || preToolHookResult.preventContinuation) {
    const result = appendPreToolAdditionalContextsToErrorResult(
      withPlanExitDeniedTurnStop(
        createPermissionErrorResult(
          canonicalToolCall,
          preToolHookResult.hookPermissionDecisionReason ??
            preToolHookResult.stopReason ??
            "Blocked by PreToolUse hook",
          {
            decision: "deny",
            mode,
            reason: preToolHookResult.hookPermissionDecisionReason ?? preToolHookResult.stopReason,
            source: "hook.PreToolUse",
          },
        ),
        {
          mode,
          planEnabled: deps.sessionModePort?.isPlanEnabled?.(),
          toolName: canonicalToolCall.name,
        },
      ),
      preToolHookResult.additionalContexts,
    );
    telemetry?.setPermissionDecision("denied");
    telemetry?.finishDenied("policy_denied");
    return result;
  }
  if (preToolHookResult.updatedInput !== undefined) {
    executionInput = normalizeToolExecutionInput({
      entry,
      input: preToolHookResult.updatedInput,
      logger: deps.logger,
      source: "hook",
    });
    const hookInputValidation = validateInput(executionInput, entry);
    if (hookInputValidation) {
      // Hook 修改后的输入校验失败会在 handler 前直接返回，旧分支没有走
      // PreToolUse context 的统一追加逻辑，导致模型只看到 schema error，看不到 Hook
      // 已产生的诊断上下文；与 deny、permission-deny 的提前失败契约不一致。
      const result = appendPreToolAdditionalContextsToErrorResult(
        createErrorResult(canonicalToolCall, hookInputValidation),
        preToolHookResult.additionalContexts,
      );
      // Hook 改写后的拒绝也要关闭已调度的工具行，否则 UI 会继续等待执行。
      await emitToolCallError(deps, canonicalToolCall.id, traceContext, turnId, result.error);
      telemetry?.finishFailed("validation", "parse", result.error);
      return result;
    }
    const updatedRuleDeferral = await checkDirectoryInstructions();
    if (updatedRuleDeferral) return updatedRuleDeferral;
  }

  const authorize = async () => {
    const permissionResult = await resolveToolPermission(
      deps,
      canonicalToolCall,
      entry,
      executionInput,
      preToolHookResult,
      deps.getMode(),
      traceContext,
      options?.signal,
      telemetry,
    );
    if (!permissionResult.allowed) {
      const result = appendPreToolAdditionalContextsToErrorResult(
        withWorkflowRefineDeniedFollowUp(
          withPlanExitDeniedTurnStop(permissionResult.result, {
            mode: deps.getMode(),
            planEnabled: deps.sessionModePort?.isPlanEnabled?.(),
            toolName: canonicalToolCall.name,
          }),
          { toolName: canonicalToolCall.name },
        ),
        preToolHookResult.additionalContexts,
      );
      if (result.error?.type === CoreErrorType.PermissionDenied) {
        telemetry?.finishDenied("user_denied");
      } else {
        telemetry?.finishFailed(
          "permission",
          errorCategoryForToolError(result.error?.type),
          result.error,
        );
      }
      return { allowed: false as const, result };
    }
    if (
      executionInput !== permissionResult.executionInput ||
      options?.capabilityRequest?.allowFile
    ) {
      executionInput = permissionResult.executionInput;
      const approvedRuleDeferral = await checkDirectoryInstructions();
      if (approvedRuleDeferral) return { allowed: false as const, result: approvedRuleDeferral };
    }
    return permissionResult;
  };
  const approved = await authorize();
  if (!approved.allowed) return approved.result;

  return executeAdmittedToolHandler({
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
    executionInput,
    preToolHookResult,
    permissionWaitMs: approved.permissionWaitMs,
    permissionState: approved.permissionState,
    authorize,
  });
}

function isEmptyToolName(toolName: string): boolean {
  return toolName.trim().length === 0;
}
