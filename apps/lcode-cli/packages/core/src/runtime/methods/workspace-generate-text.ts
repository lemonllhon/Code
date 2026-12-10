import {
  SessionEventType,
  createChildTraceContext,
  runWithModelInvocationContext,
  traceContextToLogContext,
} from "../deps.js";
import type {
  ModelInputMessage,
  ModelSelection,
  ModelRequest,
  ModelToolCall,
  ModelToolContract,
  ModelUsage,
  SessionEvent,
  TraceContext,
} from "../deps.js";
import type { OutputTokenProbeAttempt } from "@lcode/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RuntimeModelFactory } from "../types.js";
import { createRefreshRuntimeHeadersBeforeModelAttempt } from "./model-runtime-headers.js";
import { recordModelUsageFact } from "./usage-observability.js";
import { createRuntimeModel } from "./runtime-model.js";
import { workspaceExecutionPolicy } from "./workspace-execution-policy.js";
import { normalizeStreamError } from "../helpers/index.js";
import { isPlainRecord } from "../helpers/data.js";
import { auxiliaryModelOptions } from "../../model/auxiliary-model-options.js";
import { COMPOSER_PREDICTION_QUERY_SOURCE, type ComposerPredictionRequest } from "@lcode/shared";
import { withComposerPrediction } from "./composer-prediction.js";

const WORKSPACE_GENERATE_TEXT_TIMEOUT_MS = 60_000;
// 探测请求使用固定最小 prompt，避免多余推理开销；不可改写角色、文本或混入会话历史。
const CONNECTIVITY_PROBE_SYSTEM = "You are LCode connectivity probe.";
const CONNECTIVITY_PROBE_USER = "hi";
const LOW_REASONING_LEVEL = "low";
const OUTPUT_TOKEN_PROBE_USER = "Reply with OK.";
const GIT_COMMIT_MESSAGE_QUERY_SOURCE = "git_commit_message";
const WORKTREE_TASK_NAME_QUERY_SOURCE = "worktree_task_name";

export interface WorkspaceGenerateTextInput {
  composerPrediction?: ComposerPredictionRequest;
  selection: ModelSelection;
  prompt?: string;
  messages?: ModelInputMessage[];
  tools?: ModelToolContract[];
  querySource: string;
  maxOutputTokens?: number;
}

export interface WorkspaceGenerateTextResult {
  text: string;
  selection: ModelSelection;
  finishReason: string;
  usage?: ModelUsage;
  toolCalls?: ModelToolCall[];
}

export interface ModelConnectivityTestInput {
  selection: ModelSelection;
}

export interface ModelConnectivityTestOptions {
  abortSignal?: AbortSignal;
  traceContext?: TraceContext;
  /** 仅当前调用的已授权临时模型工厂，不覆盖 Runtime 共享 Factory。 */
  rawModelFactory?: RuntimeModelFactory;
  outputTokenProbe?: OutputTokenProbeAttempt;
}

export async function testModelConnectivity(
  this: AgentRuntimeInternal,
  input: ModelConnectivityTestInput,
  options?: ModelConnectivityTestOptions,
): Promise<void> {
  const baseModel = createRuntimeModel(this, {
    ...(await workspaceExecutionPolicy(
      this,
      options?.traceContext ?? this.rootTraceContext,
      options?.abortSignal,
    )),
    selection: input.selection,
    rawModelFactory: options?.rawModelFactory,
    ...(options?.outputTokenProbe ? { outputTokenProbe: options.outputTokenProbe } : {}),
  });
  // 固定 1 Token 会被要求更高输出下限的接口拒绝，不能据此判定模型不可用。
  // 预算沿用正式执行链的模型配置上限；最低档位、最小提示和 deadline 控制探测开销。
  const auxiliaryOptions = auxiliaryModelOptions(baseModel);
  const model = baseModel.bind({
    ...auxiliaryOptions,
    ...(options?.outputTokenProbe && baseModel.optionSpecs.speed?.values.includes("standard")
      ? { speed: "standard" }
      : {}),
    maxOutputTokens:
      options?.outputTokenProbe?.candidate ?? baseModel.optionSpecs.maxOutputTokens.max,
  });
  const traceContext = createChildTraceContext(options?.traceContext ?? this.rootTraceContext, {
    attributes: {
      providerId: String(model.providerId),
      modelId: String(model.modelId),
      querySource: "provider_settings_connectivity",
    },
  });
  // 调用方 signal 只增加取消入口，不能覆盖探测 deadline，否则并发网络挂起后永远占用检测槽位。
  const deadlineSignal = AbortSignal.timeout(WORKSPACE_GENERATE_TEXT_TIMEOUT_MS);
  const abortSignal = options?.abortSignal
    ? AbortSignal.any([options.abortSignal, deadlineSignal])
    : deadlineSignal;
  abortSignal.throwIfAborted();
  const request: ModelRequest = {
    abortSignal,
    messages: [
      { role: "system", content: CONNECTIVITY_PROBE_SYSTEM },
      {
        role: "user",
        content: options?.outputTokenProbe ? OUTPUT_TOKEN_PROBE_USER : CONNECTIVITY_PROBE_USER,
      },
    ],
  };
  let finished = false;
  let receivedText = false;
  let finishReason: string | undefined;
  await runWithModelInvocationContext(
    {
      metadata: traceContextToLogContext(traceContext),
      modelRequestSessionType: "other",
      modelCall: { operation: "workspace_generate_text" },
      ...(options?.outputTokenProbe ? { outputTokenProbe: options.outputTokenProbe } : {}),
      statusSink: this.createModelStatusSink(traceContext, []),
      traceContext,
      refreshRuntimeHeadersBeforeAttempt: createRefreshRuntimeHeadersBeforeModelAttempt(this, {
        abortSignal,
        model,
        sessionScopeLane: "connectivity_probe",
        traceContext,
      }),
    },
    async () => {
      const runProbe = async (probeModel: typeof model, canRetryReasoning: boolean) => {
        let emittedError = false;
        try {
          for await (const event of probeModel.streamText(request)) {
            if (event.type === "error") {
              emittedError = true;
              throw event.error;
            }
            if (event.type === "text_delta" && event.text.trim()) receivedText = true;
            if (event.type === "finish") {
              finished = true;
              finishReason = event.finishReason;
            }
          }
        } catch (error) {
          if (
            canRetryReasoning &&
            !receivedText &&
            !finished &&
            isUnsupportedReasoningEffort(error)
          )
            return false;
          throw emittedError ? normalizeStreamError(error) : error;
        }
        return true;
      };
      const canRetryReasoning =
        options?.rawModelFactory !== undefined &&
        !options.outputTokenProbe &&
        (auxiliaryOptions.reasoningLevel === "disabled" ||
          auxiliaryOptions.reasoningLevel === "none") &&
        model.optionSpecs.reasoningLevel.values.includes(LOW_REASONING_LEVEL);
      // 旧规则可能把关闭档位映射成上游不接受的 none，只在同一次临时探测内尝试最低有效档。
      if (!(await runProbe(model, canRetryReasoning))) {
        abortSignal.throwIfAborted();
        await runProbe(model.bind({ reasoningLevel: LOW_REASONING_LEVEL }), false);
      }
    },
  );
  abortSignal.throwIfAborted();
  if (!finished) throw new Error("模型连通性测试流在 finish 事件前结束");
  if (options?.outputTokenProbe?.field && (finishReason === "stop" || finishReason === "length"))
    return;
  // Bug 原因：SDK 可在未解析出正文时仍发 finish，过去将这种空结果误报为检测成功。
  // 最小文字探测必须实际收到正文并正常完成，usage 和推理不能证明用户可获得回复。
  if (!receivedText) throw new Error("模型连通性测试未返回有效文本，请导出日志检查响应解析");
  if (finishReason !== "stop") throw new Error("模型连通性测试未正常完成");
}

function isUnsupportedReasoningEffort(error: unknown): boolean {
  for (let depth = 0; depth < 8 && isPlainRecord(error); depth += 1, error = error.cause) {
    if (error.isProviderBusinessError !== true) continue;
    const summary = error.responseBodySummary;
    const param = isPlainRecord(summary) && isPlainRecord(summary.error) && summary.error.param;
    return (
      (error.responseStatus === 400 || error.responseStatus === 422) &&
      error.providerCode === "unsupported_value" &&
      (param === "reasoning.effort" || param === "reasoning_effort")
    );
  }
  return false;
}

export async function generateWorkspaceText(
  this: AgentRuntimeInternal,
  input: WorkspaceGenerateTextInput,
  options?: { abortSignal?: AbortSignal; traceContext?: TraceContext },
): Promise<WorkspaceGenerateTextResult> {
  if (input.composerPrediction)
    return withComposerPrediction(this, input, options, (prepared, abortSignal) =>
      generateWorkspaceText.call(this, prepared, { ...options, abortSignal }),
    );
  assertWorkspaceModelInput(input);
  const querySource = input.querySource.trim() || "workspace_generate_text";
  const traceContext = options?.traceContext ?? this.rootTraceContext;
  const operationTelemetry = this.agentTelemetry.detached({
    executionKind: querySource === COMPOSER_PREDICTION_QUERY_SOURCE ? "background" : "foreground",
    operation:
      querySource === GIT_COMMIT_MESSAGE_QUERY_SOURCE
        ? "workspace_git_commit_message"
        : "workspace_generate_text",
    targetKind: "workspace",
    trigger: querySource === COMPOSER_PREDICTION_QUERY_SOURCE ? "scheduler" : "user",
    traceContext,
  });
  return operationTelemetry.run(async () => {
    try {
      const result = await generateWorkspaceTextImpl.call(this, input, options);
      operationTelemetry.setResultType("text");
      operationTelemetry.finishCompleted();
      return result;
    } catch (error) {
      if (options?.abortSignal?.aborted) {
        operationTelemetry.finishCancelled("abort_signal");
      } else {
        operationTelemetry.finishFailed("execute", "unknown", error);
      }
      throw error;
    }
  });
}

async function generateWorkspaceTextImpl(
  this: AgentRuntimeInternal,
  input: WorkspaceGenerateTextInput,
  options?: { abortSignal?: AbortSignal; traceContext?: TraceContext },
): Promise<WorkspaceGenerateTextResult> {
  assertWorkspaceModelInput(input);
  const requestedSelection = input.selection;
  const querySource = input.querySource.trim() || "workspace_generate_text";
  const baseModel = createRuntimeModel(this, {
    selection: requestedSelection,
    ...(await workspaceExecutionPolicy(
      this,
      options?.traceContext ?? this.rootTraceContext,
      options?.abortSignal,
    )),
  });
  // 辅助请求需要的是最低公开档位，不是扫描 off/nothink 等名称后强制关闭。
  const model =
    querySource === GIT_COMMIT_MESSAGE_QUERY_SOURCE ||
    querySource === WORKTREE_TASK_NAME_QUERY_SOURCE ||
    querySource === COMPOSER_PREDICTION_QUERY_SOURCE
      ? baseModel.bind(auxiliaryModelOptions(baseModel))
      : baseModel;
  const baseTraceContext = options?.traceContext ?? this.rootTraceContext;
  const modelTraceContext = createChildTraceContext(baseTraceContext, {
    attributes: {
      model: `${model.providerId}/${model.modelId}`,
      querySource,
    },
  });

  const events: SessionEvent[] = [];
  const messages: ModelInputMessage[] = input.messages
    ? input.messages.map((message) => ({ ...message }))
    : [{ role: "user", content: input.prompt!.trim() }];
  const isPrediction = querySource === COMPOSER_PREDICTION_QUERY_SOURCE;
  const tools = input.tools ?? [];
  const modelRequestEvent = this.createEvent(
    SessionEventType.ModelRequest,
    {
      messages: isPrediction ? [] : messages,
      providerId: String(model.providerId),
      modelId: String(model.modelId),
      querySource,
      toolCount: tools.length,
    },
    modelTraceContext,
  );
  await this.appendEvent(modelRequestEvent, modelTraceContext);
  events.push(modelRequestEvent);

  const modelStartedAt = Date.now();
  const networkEventStartIndex = events.length;
  const abortSignal =
    options?.abortSignal ?? AbortSignal.timeout(WORKSPACE_GENERATE_TEXT_TIMEOUT_MS);
  // Git Commit 调用方曾传入固定 256，Core 又按 querySource 丢弃，形成虚假接口。
  // 通用生成入口只处理调用方真实提供的预算；Git 辅助调用不再由上游伪造固定上限。
  const requestMaxOutputTokens =
    querySource === GIT_COMMIT_MESSAGE_QUERY_SOURCE ? undefined : input.maxOutputTokens;

  const modelRequest = {
    abortSignal,
    messages,
    tools,
    ...(requestMaxOutputTokens === undefined
      ? {}
      : { options: { maxOutputTokens: requestMaxOutputTokens } }),
  };

  const result = await runWithModelInvocationContext(
    {
      metadata: traceContextToLogContext(modelTraceContext),
      modelRequestSessionType: "other" as const,
      modelCall: {
        operation:
          querySource === GIT_COMMIT_MESSAGE_QUERY_SOURCE
            ? "workspace_git_commit_message"
            : "workspace_generate_text",
        ...(querySource === GIT_COMMIT_MESSAGE_QUERY_SOURCE && model.options.reasoningLevel
          ? { reasoning: { requestedLevel: model.options.reasoningLevel } }
          : {}),
      },
      statusSink: this.createModelStatusSink(modelTraceContext, events),
      traceContext: modelTraceContext,
      refreshRuntimeHeadersBeforeAttempt: createRefreshRuntimeHeadersBeforeModelAttempt(this, {
        abortSignal,
        model,
        sessionScopeLane: querySource,
        traceContext: modelTraceContext,
      }),
    },
    () => model.generateText(modelRequest),
  ).catch(async (error: unknown) => {
    await recordModelUsageFact(this, {
      error,
      events,
      model,
      networkEventStartIndex,
      querySource,
      startedAt: modelStartedAt,
      status: "error",
      traceContext: modelTraceContext,
    });
    throw error;
  });

  const toolCalls = this.extractToolCallsFromResult(result);
  const modelCompleteEvent = this.createEvent(
    SessionEventType.ModelComplete,
    {
      // 未接受的灰字不是会话正文；只保留辅助请求的用量和结束事实。
      content: isPrediction ? "" : result.text,
      querySource,
      stopReason: result.finishReason,
      toolCallCount: toolCalls.length,
      usage: result.usage,
    },
    modelTraceContext,
  );
  await this.appendEvent(modelCompleteEvent, modelTraceContext);
  events.push(modelCompleteEvent);
  await recordModelUsageFact(this, {
    events,
    model,
    networkEventStartIndex,
    querySource,
    result,
    startedAt: modelStartedAt,
    status: "completed",
    toolCallCount: toolCalls.length,
    traceContext: modelTraceContext,
  });

  return {
    text: result.text,
    selection: {
      providerId: requestedSelection.providerId,
      modelId: requestedSelection.modelId,
      ...(requestedSelection.options ? { options: { ...requestedSelection.options } } : {}),
    },
    finishReason: result.finishReason,
    usage: result.usage,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
  };
}

function assertWorkspaceModelInput(input: WorkspaceGenerateTextInput): void {
  if (input.messages && input.messages.length > 0) return;
  if (input.prompt?.trim()) return;
  throw new Error("模型文本生成 prompt 或 messages 不能为空");
}
