import type { RuntimeModelTextResult } from "../types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { CoreErrorType, createCoreError } from "../deps.js";
import {
  createTurnCancelledError,
  projectExecutionErrorPayload,
  toTokenUsageInfo,
} from "../helpers/index.js";
import {
  countContextPrefixMessages,
  createRuntimeAssistantEntry,
  createRuntimeUserEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import type { RegularTurnLoopState, TurnRequestState } from "./turn-loop-state.js";

const OUTPUT_TOKEN_CONTINUE_PROMPT =
  "Output token limit hit. Resume directly — no apology, no recap of what you were doing. Pick up mid-thought if that is where the cut happened. Break remaining work into smaller pieces.";

const INCOMPLETE_EMPTY_CONTINUE_PROMPT =
  "Your previous response ended unexpectedly before producing a reply or tool call. Continue directly — no apology, no recap.";

const REASONING_ONLY_CONTINUE_PROMPT =
  "The previous response contained reasoning but no answer or tool call. Continue the original task from the existing results. Do not repeat completed actions. Provide the answer or take the next authorized step.";

const OUTPUT_TOKEN_LIMIT_ERROR_MESSAGE = "The model's response exceeded the output token maximum.";

const INCOMPLETE_EMPTY_RESPONSE_ERROR_MESSAGE =
  "The model response ended unexpectedly without producing any text or tool call.";

const MAX_OUTPUT_TOKEN_CONTINUATIONS = 3;
export const MAX_INCOMPLETE_EMPTY_CONTINUATIONS = 2;
const OUTPUT_LIMIT_RAW_REASONS = new Set([
  "max_tokens",
  "max_output_tokens",
  "model_context_window_exceeded",
]);
const INCOMPLETE_EMPTY_FINISH_REASONS = new Set(["other", "unknown", "error"]);

type OutputTokenContinuationDecision = "continue" | "exhausted" | "none";

export function classifyOutputTokenContinuation(input: {
  finishReason: string | undefined;
  rawFinishReason: string | undefined;
  toolCallCount: number;
  continuationCount: number;
}): OutputTokenContinuationDecision {
  if (input.toolCallCount > 0) return "none";
  if (!isOutputTokenLimitFinishReason(input.finishReason, input.rawFinishReason)) {
    return "none";
  }
  return input.continuationCount < MAX_OUTPUT_TOKEN_CONTINUATIONS ? "continue" : "exhausted";
}

export function isIncompleteEmptyFinishReason(
  finishReason: string | undefined,
  rawFinishReason: string | undefined,
): boolean {
  const normalizedFinish = finishReason?.trim().toLowerCase() ?? "";
  if (normalizedFinish.length > 0 && !INCOMPLETE_EMPTY_FINISH_REASONS.has(normalizedFinish)) {
    return false;
  }
  const normalizedRaw = rawFinishReason?.trim().toLowerCase() ?? "";
  if (normalizedRaw.length > 0 && !INCOMPLETE_EMPTY_FINISH_REASONS.has(normalizedRaw)) {
    return false;
  }
  return true;
}

export function classifyIncompleteEmptyContinuation(input: {
  reasoningOnlyStop?: true;
  reasoningOnlyContinuationUsed?: true;
  finishReason: string | undefined;
  rawFinishReason: string | undefined;
  responseLength: number;
  toolCallCount: number;
  continuationCount: number;
}): OutputTokenContinuationDecision {
  // 根因：上游流在仅输出少量思考后以 finishReason=other/unknown/error 提前结束时，
  // 因 usage 非零不会被 adapter/core 的零用量空响应保护拦截，此前会静默结束为空回复。
  // 修复依据：仅在无可见正文、无工具调用且原始/归一化 finishReason 均非明确终态（如 stop/
  // content-filter/refusal/length）时允许有界自动续跑，耗尽后转显式可重试错误。
  if (input.responseLength > 0 || input.toolCallCount > 0) return "none";
  // #45：已交付思考后不能重放同一请求。仅接受适配器核实过的正常终态，
  // 连续空答共用原预算，避免 stop 与 unknown 交替时再次续写。
  if (input.reasoningOnlyStop || input.reasoningOnlyContinuationUsed) {
    const normalEnd = /^(?:stop|end_turn|completed)$/iu;
    const raw = input.rawFinishReason?.trim();
    if (normalEnd.test(input.finishReason?.trim() ?? "") && (!raw || normalEnd.test(raw))) {
      return input.reasoningOnlyContinuationUsed || input.continuationCount > 0
        ? "exhausted"
        : "continue";
    }
    if (
      input.reasoningOnlyContinuationUsed &&
      isIncompleteEmptyFinishReason(input.finishReason, input.rawFinishReason)
    )
      return "exhausted";
    return "none";
  }
  if (!isIncompleteEmptyFinishReason(input.finishReason, input.rawFinishReason)) {
    return "none";
  }
  return input.continuationCount < MAX_INCOMPLETE_EMPTY_CONTINUATIONS ? "continue" : "exhausted";
}

export function isOutputTokenLimitFinishReason(
  finishReason: string | undefined,
  rawFinishReason: string | undefined,
): boolean {
  // 有意设计（非 Bug）：成功响应的 model_context_window_exceeded 属于 Continue。

  // 即使 content 全空也共享最多 3 次恢复;
  // Anthropic 允许 input 未超窗但 input + max_tokens 超窗；生成填满窗口会截断成功响应，
  // 这不等同于 input 本身超窗导致的请求失败，不能仅按名称转成异常并抢先 Reactive Compact。
  // 行为差异：之前见该成功 stop reason 就尝试 Reactive Compact；现在先保存 partial、
  // 追加 Continue，再回到 outer loop 检查 Micro/Auto Compact，需要时压缩后发起续写。
  // 续写若抛出真实超窗异常，Reactive Compact 成功后重试当前续写，无法恢复则报错；
  // 压缩既不额外追加 Continue，也不重置已用次数，三次限制不包含压缩请求和异常重试。
  // 第四次仍为成功截断时按输出上限报错，不再额外尝试一次 Reactive Compact。
  // 因此，若服务端持续返回该标记而本地自动压缩未触发，可能多次无效续写后耗尽；
  // 此取舍保留了先续写、按需压缩的原约定，不保证下一次续写一定成功。
  return finishReason === "length" || OUTPUT_LIMIT_RAW_REASONS.has(rawFinishReason ?? "");
}

function createOutputTokenContinuationEntry(): RuntimeMessageEntry {
  return {
    ...createRuntimeUserEntry(OUTPUT_TOKEN_CONTINUE_PROMPT),
    queryScope: "output_token_continuation",
  };
}

function createIncompleteEmptyContinuationEntry(reasoningOnly: boolean): RuntimeMessageEntry {
  return {
    ...createRuntimeUserEntry(
      reasoningOnly ? REASONING_ONLY_CONTINUE_PROMPT : INCOMPLETE_EMPTY_CONTINUE_PROMPT,
    ),
    queryScope: "output_token_continuation",
  };
}

export function isOutputTokenContinuationEntry(entry: RuntimeMessageEntry): boolean {
  return entry.kind !== "attachment" && entry.queryScope === "output_token_continuation";
}

export function filterOutputTokenContinuationEntries(
  entries: readonly RuntimeMessageEntry[],
): readonly RuntimeMessageEntry[] {
  const firstContinuation = entries.findIndex(isOutputTokenContinuationEntry);
  if (firstContinuation < 0) return entries;
  return entries.filter((entry) => !isOutputTokenContinuationEntry(entry));
}

export function preserveCanonicalContextPrefix(
  currentCanonicalEntries: readonly RuntimeMessageEntry[],
  turnLocalEntries: readonly RuntimeMessageEntry[],
): readonly RuntimeMessageEntry[] {
  // 配置刷新会立即替换 canonical prefix，而恢复链继续持有原子 Turn 的旧
  // prefix。turn-local Compact 若整体回写会撤销刷新，因此只提交转换后的 conversation tail。
  return [
    ...currentCanonicalEntries.slice(0, countContextPrefixMessages(currentCanonicalEntries)),
    ...turnLocalEntries.slice(countContextPrefixMessages(turnLocalEntries)),
  ];
}

export function appendTurnRequestEntries(
  state: TurnRequestState,
  entries: readonly RuntimeMessageEntry[],
): void {
  if (entries.length === 0) return;
  state.entries = [...state.entries, ...entries];
}

export function commitTurnRequestEntries(
  runtime: AgentRuntimeInternal,
  state: TurnRequestState,
  entries: readonly RuntimeMessageEntry[],
): void {
  if (entries.length === 0) return;
  assertTurnRequestBranch(runtime, state);
  runtime.messageHistory.addEntries(entries);
  appendTurnRequestEntries(state, entries);
}

export function assertTurnRequestBranch(
  runtime: AgentRuntimeInternal,
  state: Pick<TurnRequestState, "branchGeneration">,
): void {
  // 取消信号不能作为写入资格：普通 Stop 仍需闭合 sibling results；
  // 只有 rewind 改变代次，才说明原调用已离开当前历史，必须拒绝迟到结果。
  if (state.branchGeneration !== runtime.branchGeneration) {
    throw createTurnCancelledError(undefined);
  }
}

export function commitAssistantToTurnRequest(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  result: RuntimeModelTextResult,
  toolCalls: Parameters<typeof createRuntimeAssistantEntry>[1],
): boolean {
  const reasoning = result.reasoning?.filter(hasAssistantReasoningContent);
  const hasAssistantContent =
    state.modelResponse.length > 0 || (reasoning?.length ?? 0) > 0 || (toolCalls?.length ?? 0) > 0;
  if (!hasAssistantContent) return false;
  // provider result metadata 可能报告别的模型；assistant 归因必须使用
  // Turn 已绑定的 Model，避免恢复链重新引入旧的 provider-owned 模型身份。
  const modelRef = { providerId: state.model.providerId, modelId: state.model.modelId };
  commitTurnRequestEntries(runtime, state.turnRequestState, [
    {
      ...createRuntimeAssistantEntry(
        state.modelResponse,
        toolCalls,
        reasoning,
        modelRef,
        toTokenUsageInfo(result.usage),
      ),
      ...(result.archiveUsageSignature
        ? { archiveUsageSignature: result.archiveUsageSignature }
        : {}),
    },
  ]);
  return true;
}

export function hasAssistantReasoningContent(
  reasoning: NonNullable<RuntimeModelTextResult["reasoning"]>[number],
): boolean {
  return reasoning.text.length > 0 || Object.keys(reasoning.providerOptions ?? {}).length > 0;
}

export function appendOutputTokenContinuation(state: TurnRequestState): void {
  appendTurnRequestEntries(state, [createOutputTokenContinuationEntry()]);
  state.outputTokenContinuationCount += 1;
}

export function appendIncompleteEmptyContinuation(
  state: TurnRequestState,
  reasoningOnly = false,
): void {
  appendTurnRequestEntries(state, [createIncompleteEmptyContinuationEntry(reasoningOnly)]);
  if (reasoningOnly) state.reasoningOnlyContinuationUsed = true;
  state.incompleteEmptyContinuationCount = (state.incompleteEmptyContinuationCount ?? 0) + 1;
}

export function isTurnContinuationRecoveryActive(state: TurnRequestState): boolean {
  return (
    state.outputTokenContinuationCount > 0 || (state.incompleteEmptyContinuationCount ?? 0) > 0
  );
}

export function completeOutputTokenRecovery(state: TurnRequestState): void {
  state.outputTokenContinuationCount = 0;
  state.incompleteEmptyContinuationCount = 0;
  state.reasoningOnlyContinuationUsed = undefined;
}

export function finishOutputTokenRecovery(state: TurnRequestState): void {
  completeOutputTokenRecovery(state);
}

export function createContinuationExhaustedError(input: {
  kind: "output_limit" | "incomplete_empty";
  reasoningOnlyContinuationUsed?: true;
  finishReason?: string;
  rawFinishReason?: string;
}): {
  error: ReturnType<typeof createCoreError>;
  persistedError: { data: Record<string, unknown>; name: string };
} {
  const isOutputLimit = input.kind === "output_limit";
  const reasoningOnly = !isOutputLimit && input.reasoningOnlyContinuationUsed;
  const message = reasoningOnly
    ? "The model still returned no answer or tool call after one continuation. Check completed actions before continuing."
    : isOutputLimit
      ? OUTPUT_TOKEN_LIMIT_ERROR_MESSAGE
      : INCOMPLETE_EMPTY_RESPONSE_ERROR_MESSAGE;
  const reason = reasoningOnly
    ? "empty_model_response"
    : isOutputLimit
      ? "model_output_limit_exceeded"
      : "incomplete_empty_model_response";
  const error = createCoreError(CoreErrorType.ModelError, message, {
    context: {
      providerCode: reasoningOnly ? "reasoning_only_response" : reason,
      reason,
      source: "provider",
      ...(!isOutputLimit && input.finishReason !== undefined
        ? { finishReason: input.finishReason }
        : {}),
      ...(!isOutputLimit && input.rawFinishReason !== undefined
        ? { rawFinishReason: input.rawFinishReason }
        : {}),
    },
    recoverable: true,
  });
  const projection = projectExecutionErrorPayload(error, message);
  return {
    error,
    persistedError: {
      name: projection.code ?? error.type,
      data: {
        ...(projection.code ? { code: projection.code } : {}),
        message: projection.message,
        // 既有 cold hydration 用 retryable 恢复 UI recoverable；这里复用该字段，
        // 不为单一错误扩展 transcript/hydration schema。
        retryable: error.recoverable,
        ...(projection.attribution ? { attribution: projection.attribution } : {}),
      },
    },
  };
}
