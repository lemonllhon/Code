import { ModelErrorCode, type Logger } from "@lcode/contracts";
import {
  normalizeUsage,
  normalizeToolCalls,
  normalizeToolResults,
  normalizeSources,
  normalizeReasoning,
} from "./runner-normalization.js";
import { AiSdkModelAdapterError } from "./errors.js";
import { exhaustedEmptyCompletionError, handOffReasoningOnly } from "./empty-completion-retry.js";
import {
  hasServerToolEvidence,
  isToolOrArtifact,
  STREAM_TOOL_EVIDENCE,
} from "./runner-diagnostic-summary.js";
import { detectProviderBusinessFinishError } from "./provider-finish-business-error.js";
import { observeToolChoiceCompletion } from "./tool-choice-assist.js";
import type {
  AiSdkGenerateTextResult,
  AiSdkModelTextRequest,
  ResolvedAiSdkModel,
} from "./runner-runtime.js";
import {
  isExpectedRawStop,
  isReasoningOnlyStopCompletion,
  isZeroOutputModelCompletion,
} from "./runner-diagnostics.js";

export function normalizeGenerateTextCompletion(
  result: AiSdkGenerateTextResult,
  logger: Logger | undefined,
  request: AiSdkModelTextRequest,
  emptyRetries: number,
) {
  // totalUsage 会丢弃 raw；明确的零必须从单次 usage 的原始字段取得证据。
  const usage = normalizeUsage(result.totalUsage ?? result.usage, result.usage?.raw);
  const toolCalls = normalizeToolCalls(result, logger);
  const toolResults = normalizeToolResults(result, toolCalls);
  const reasoning = normalizeReasoning(result.reasoning);
  const text = request.responseJsonSchema ? serializeStructuredOutput(result) : result.text;
  const reasoningLength = reasoning?.reduce((total, block) => total + block.text.length, 0) ?? 0;
  // SDK 原生字段优先，防止把拒绝、过滤或截断误当作可以续写的 stop。
  const rawFinishReason = result.rawFinishReason ?? result.providerMetadata?.rawFinishReason;
  const summary = {
    finishReason: result.finishReason,
    reasoningLength,
    toolCallCount: toolCalls?.length ?? 0,
  };
  const reasoningOnly = isReasoningOnlyStopCompletion({
    ...summary,
    rawFinishReason,
    nonWhitespaceTextLength: text.trim().length,
  });
  const empty =
    reasoningOnly || isZeroOutputModelCompletion({ ...summary, textLength: text.length, usage });
  if (
    empty &&
    request.preserveProviderStreamBoundaries !== true &&
    ((reasoningOnly && !isExpectedRawStop(rawFinishReason)) ||
      STREAM_TOOL_EVIDENCE in result ||
      toolResults?.length ||
      result.content?.some((part) => isToolOrArtifact(part.type)) ||
      result.sources?.length ||
      result.files?.length ||
      // 聚合结果与最后一步可能没有早先步骤的工具痕迹。
      result.steps?.some(
        (step) =>
          step.toolCalls?.length ||
          step.toolResults?.length ||
          step.content?.some((part) => isToolOrArtifact(part.type)) ||
          hasServerToolEvidence(step.usage?.raw),
      ) ||
      hasServerToolEvidence(result.usage?.raw) ||
      hasServerToolEvidence(result.totalUsage?.raw))
  ) {
    // 不明停止原因或未配对的工具结果、产物、服务端用量都不能重发。
    throw exhaustedEmptyCompletionError(reasoningOnly);
  }
  const handOff = reasoningOnly && handOffReasoningOnly(request, emptyRetries);
  return {
    completion: {
      usage,
      toolCalls,
      reasoning,
      toolResults,
      sources: normalizeSources(result),
      text,
      finishReason: result.finishReason,
      providerMetadata:
        !handOff || result.rawFinishReason === undefined
          ? result.providerMetadata
          : { ...result.providerMetadata, rawFinishReason: result.rawFinishReason },
      ...(handOff ? { reasoningOnlyStop: true as const } : {}),
    },
    zeroOutput: empty && !handOff,
    reasoningOnly,
  };
}

export function assertGenerateTextFinish(
  resolved: ResolvedAiSdkModel,
  result: AiSdkGenerateTextResult,
): void {
  const error = detectProviderBusinessFinishError({
    providerId: String(resolved.providerId),
    providerKind: resolved.providerKind,
    source: {
      finishReason: result.finishReason,
      providerMetadata: result.providerMetadata,
      rawFinishReason: result.rawFinishReason ?? result.providerMetadata?.rawFinishReason,
      response: (result as unknown as { response?: unknown }).response,
    },
  });
  if (error) throw error;
}

export function serializeStructuredOutput(result: unknown): string {
  const output = (result as { output?: unknown }).output;
  if (output === undefined) {
    throw new Error("Structured output is unavailable");
  }
  const serialized = JSON.stringify(output);
  if (serialized === undefined) {
    throw new Error("Structured output is unavailable");
  }
  return serialized;
}

export function waitForGenerateTextOrAbort<T>(
  pending: Promise<T>,
  abortSignal: AbortSignal | undefined,
): Promise<T> {
  if (!abortSignal) {
    return pending;
  }

  return new Promise<T>((resolve, reject) => {
    const cleanup = (): void => {
      abortSignal.removeEventListener("abort", onAbort);
    };
    const onAbort = (): void => {
      cleanup();
      reject(
        abortSignal.reason instanceof Error
          ? abortSignal.reason
          : new Error("Model request was cancelled."),
      );
    };

    // Provider promise 已创建后，即使取消先赢也必须先观察其 settle；否则 fast-abort
    // 分支会遗留未处理 rejection，并可能直接终止 CLI 进程。
    pending.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
    if (abortSignal.aborted) {
      onAbort();
      return;
    }

    abortSignal.addEventListener("abort", onAbort, { once: true });
  });
}

export function observeGenerateToolChoice(
  state: { resolved?: ResolvedAiSdkModel; attemptRequest: AiSdkModelTextRequest },
  toolCalls: readonly { name: string }[] | undefined,
  finishReason: string | undefined,
  logger: Logger | undefined,
): void {
  if (!state.resolved) return;
  observeToolChoiceCompletion({
    providerId: String(state.resolved.providerId),
    modelId: String(state.resolved.modelId),
    providerKind: state.resolved.providerKind,
    toolChoice: state.attemptRequest.toolChoice,
    toolCalls,
    finishReason,
    logger,
  });
}

export function generationExhaustedError(requestId: string): AiSdkModelAdapterError {
  return new AiSdkModelAdapterError(
    ModelErrorCode.ModelRequestFailed,
    "Model request failed before an attempt could complete",
    { context: { requestId } },
  );
}
