import { traceContextToLogContext } from "../deps.js";
import type { ModelRequestAuth } from "@lcode/contracts";
import { ModelErrorCode, ModelFailureReason, ModelProtocolError } from "@lcode/contracts";
import type { LCodeModelAccountAccess } from "@lcode/shared";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import type { Model, ModelInputMessage, TraceContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";

const MAX_SESSION_SCOPE_LANE_LENGTH = 128;
const EMPTY_ASSISTANT_CONTENT_FALLBACK = "(no content)";
/**
 * 超过此耗时（5 分钟）的工具批次（如工作流 escalate、长时 Bash、用户审批/问答或系统休眠）
 * 极可能已跨越 OAuth 驱动的空闲池（5 分钟）或挂起租约窗口（10 分钟）；允许 attempt=1
 * 声明脱离续接以便租约过期时平滑冷重建，同时仍优先复用尚存活的热会话。
 */
export const DETACHED_TOOL_CONTINUATION_ELAPSED_THRESHOLD_MS = 5 * 60_000;

function normalizeSessionScopeLane(lane: string | undefined): string | undefined {
  const trimmed = lane?.trim();
  return trimmed ? trimmed.slice(0, MAX_SESSION_SCOPE_LANE_LENGTH) : undefined;
}

interface TrailingToolBatch {
  firstToolIndex: number;
  lastToolIndex: number;
  precedingAssistantIndex: number;
}

/**
 * 根因：上轮流在思考阶段被 sendQueuedNow 抢占或 Stop 取消后，Core 会落盘仅含 reasoning（或空白占位）
 * 且无 toolCalls 的 assistant 消息；Adapter 随后通过 normalizeReasoningHistory 剥离该壳消息，使前一条
 * tool_result 重新直接相邻于末尾 user，但 Core 刷新请求头闭包仍停在归一化前，导致 findTrailingToolBatch
 * 撞上该 assistant 壳消息误返 undefined，漏发 allowDetachedToolContinuation 触发 409。
 * 修复依据：与 Adapter normalizeReasoningHistory 保持同一剥离口径，跳过无 toolCalls 且仅含 reasoning /
 * 空白 / "(no content)" 占位的 assistant 壳消息；任何含真实文本或 toolCalls 的 assistant 仍立即阻断回溯。
 */
function isStrippableEmptyAssistantMessage(message: ModelInputMessage | undefined): boolean {
  if (!message || message.role !== "assistant") return false;
  if (Array.isArray(message.toolCalls) && message.toolCalls.length > 0) return false;
  if (typeof message.content === "string") {
    const trimmed = message.content.trim();
    return trimmed.length === 0 || trimmed === EMPTY_ASSISTANT_CONTENT_FALLBACK;
  }
  if (!Array.isArray(message.content) || message.content.length === 0) return false;
  return message.content.every(
    (block) =>
      block.type === "reasoning" ||
      (block.type === "text" &&
        (block.text.trim().length === 0 || block.text.trim() === EMPTY_ASSISTANT_CONTENT_FALLBACK)),
  );
}

function findTrailingToolBatch(
  messages: readonly ModelInputMessage[],
): TrailingToolBatch | undefined {
  let index = messages.length - 1;
  while (index >= 0) {
    const message = messages[index];
    if (message?.role === "assistant") {
      if (isStrippableEmptyAssistantMessage(message)) {
        index -= 1;
        continue;
      }
      return undefined;
    }
    if (message?.role === "tool") break;
    index -= 1;
  }
  if (index < 0) return undefined;
  const lastToolIndex = index;
  while (index >= 0 && messages[index]?.role === "tool") {
    index -= 1;
  }
  const firstToolIndex = index + 1;
  while (index >= 0) {
    const message = messages[index];
    if (message?.role === "assistant" && !isStrippableEmptyAssistantMessage(message)) {
      break;
    }
    index -= 1;
  }
  return { firstToolIndex, lastToolIndex, precedingAssistantIndex: index };
}

function isTrailingToolBatchPreservedTail(
  batch: TrailingToolBatch,
  sourceEntries?: readonly (RuntimeMessageEntry | undefined)[],
): boolean {
  if (!sourceEntries?.length) return false;
  for (let index = batch.firstToolIndex; index <= batch.lastToolIndex; index += 1) {
    if (sourceEntries[index]?.metadata?.compactProvenance !== "preserved_tail") {
      return false;
    }
  }
  return true;
}

/**
 * 根因：子智能体 maxTurns 收口步拦截幻觉工具调用后追加的无工具抢救提示，以及工具批次后空正文/仅思考被剥离时的
 * 输出截断续写与异常空响应续写，均通过 `queryScope: "output_token_continuation"` 合成 user 消息发起下一请求；
 * 此时紧邻的工具批次早已在前一次请求中送达上游并消费租约，但合成 user 不计入 `latestRealUserMessageIndex`，
 * 导致 attempt=1 漏发 `allowDetachedToolContinuation` 并在 OAuth 驱动（如 lemon-codex / agy）触发不可重试 409。
 * 修复依据：仅当 `batch.lastToolIndex` 之后存在非附件的 `queryScope === "output_token_continuation"` 条目时放行；
 * 普通 `<system-reminder>` 附件与 `legacy_synthetic` 仍返回 false，保持实时工具续接首发崩溃 fail-closed 409。
 */
function hasTrailingOutputTokenContinuation(
  batch: TrailingToolBatch,
  sourceEntries?: readonly (RuntimeMessageEntry | undefined)[],
): boolean {
  if (!sourceEntries?.length) return false;
  for (let index = batch.lastToolIndex + 1; index < sourceEntries.length; index += 1) {
    const entry = sourceEntries[index];
    if (entry && entry.kind !== "attachment" && entry.queryScope === "output_token_continuation") {
      return true;
    }
  }
  return false;
}

/**
 * 判断本次主对话请求的末尾工具结果批次是否全部来自压缩边界的 `preserved_tail`。
 *
 * 根因：mid_turn / reactive / background compact 会用摘要替换对话前缀并保留末尾
 * `[assistant(tool_use), tool(tool_result)]`（带 `compactProvenance: "preserved_tail"`）。
 * 后续首条模型请求在 Anthropic 线上末尾仍为 `user([tool_result, ...])`，但旧 CLI ACP
 * 会话前缀已重建，不应在旧 `Proc` 已退场或冷恢复时被 409 拦死。
 *
 * 修复依据：复用 `compactProvenance === "preserved_tail"` 这一唯一事实源，不引入第二份状态。
 * 跳过紧随工具结果之后的非 `assistant` 提醒/用户消息；仅当末尾确实存在 `role === "tool"` 批次
 * 且批次内每一条都来自 `preserved_tail` 时返回 true。一旦后续步骤产生新的实时工具调用，
 * 其 `compactProvenance` 为空，立即恢复严格 409 校验。
 */
export function hasTrailingCompactedToolResults(
  messages: readonly ModelInputMessage[],
  sourceEntries?: readonly (RuntimeMessageEntry | undefined)[],
): boolean {
  const batch = findTrailingToolBatch(messages);
  if (!batch) return false;
  return isTrailingToolBatchPreservedTail(batch, sourceEntries);
}

export interface DetachedToolContinuationInput {
  attempt?: number;
  isTurnEntryStep?: boolean;
  latestRealUserMessageIndex?: number;
  messages: readonly ModelInputMessage[];
  model?: Pick<Model, "providerId" | "modelId">;
  precedingToolBatchDurationMs?: number;
  sourceEntries?: readonly (RuntimeMessageEntry | undefined)[];
  streamRecovery?: boolean;
}

/**
 * 唯一事实源：判定本次出站请求在无活跃 CLI/ACP 工具租约（`matches === 0`）时，
 * 是否允许声明 `allowDetachedToolContinuation: true` 以基于自洽历史重建 ACP 会话。
 *
 * 根因：此前仅对 `preserved_tail` 放行，导致三类合法场景在旧租约已消费或已退场时被 409 误杀：
 * 1) `continueWith()` 清空租约后 `agy` 输出超时/断流，Core `streamRecovery` 或 Adapter `attempt > 1` 重试；
 * 2) 上一轮 Turn 停在 `tool_result` 后开启新 Turn（`isTurnEntryStep`）或末尾追加真实用户输入（Anthropic 序列化将
 *    `tool_result` 与新 `user` 合并在同一末尾 `user` 消息）；
 * 3) 工具批次后发生跨模型/跨供应商故障切换，新目标 `(providerId, modelId)` 不可能持有旧模型租约。
 *
 * 修复依据：实时工具续接首发（`modelStepCount > 0, attempt === 1`、同模型、无真实用户输入、非压缩尾部）仍返回
 * `false`，保证本地工具执行期间 Worker 崩溃或租约失配继续 fail-closed 409；若旧租约仍存活（`matches === 1`），
 * Host transport 仍会优先路由到原 epoch 复用会话或清理旧 `Proc`。
 */
export function shouldAllowDetachedToolContinuation(input: DetachedToolContinuationInput): boolean {
  const batch = findTrailingToolBatch(input.messages);
  if (!batch) return false;
  if (input.streamRecovery) return true;
  if (typeof input.attempt === "number" && input.attempt > 1) return true;
  if (input.isTurnEntryStep) return true;
  if (
    input.latestRealUserMessageIndex !== undefined &&
    input.latestRealUserMessageIndex > batch.lastToolIndex
  ) {
    return true;
  }
  if (input.model && batch.precedingAssistantIndex >= 0) {
    const assistant = input.messages[batch.precedingAssistantIndex];
    const assistantProvider = assistant?.providerId?.trim();
    const assistantModel = assistant?.modelId?.trim();
    if (
      (assistantProvider && assistantProvider !== String(input.model.providerId)) ||
      (assistantModel && assistantModel !== String(input.model.modelId))
    ) {
      return true;
    }
  }
  if (hasTrailingOutputTokenContinuation(batch, input.sourceEntries)) {
    return true;
  }
  // 根因：工作流 escalate、长耗时 Bash 或长时间权限等待超过供应商 pendingTurns 租约（10 分钟）后，
  // attempt=1 仍返回 false，导致主对话与有界子代理直接命中不可重试 409 continuation_conflict。
  // 修复依据：仅当紧邻工具批次耗时达到 5 分钟阈值时放行；常规短耗时实时续接仍严格返回 false。
  if (
    typeof input.precedingToolBatchDurationMs === "number" &&
    Number.isFinite(input.precedingToolBatchDurationMs) &&
    input.precedingToolBatchDurationMs >= DETACHED_TOOL_CONTINUATION_ELAPSED_THRESHOLD_MS
  ) {
    return true;
  }
  return isTrailingToolBatchPreservedTail(batch, input.sourceEntries);
}

export function createRefreshRuntimeHeadersBeforeModelAttempt(
  runtime: AgentRuntimeInternal,
  input: {
    abortSignal?: AbortSignal;
    allowDetachedToolContinuation?: boolean | ((attempt: number) => boolean);
    model: Model;
    sessionScopeLane?: string;
    traceContext: TraceContext;
  },
):
  | (((attemptInput: {
      accountAccess?: LCodeModelAccountAccess;
      routingTokens?: {
        input?: number;
        output?: number;
        total?: number;
        quality: "bound" | "estimated";
      };
      routingCompatibilityKey?: string;
      attempt: number;
      reason?: "model-request";
      abortSignal?: AbortSignal;
    }) => Promise<{
      headersApplied: boolean;
      requestAuth?: ModelRequestAuth;
    }>) & { routeApiKeys?: boolean })
  | undefined {
  const runtimeHeadersPort = runtime.providerRuntimeHeadersPort;
  if (
    !runtimeHeadersPort ||
    !(
      runtimeHeadersPort.shouldRefreshBeforeModelRequest?.({
        providerId: String(input.model.providerId),
        modelId: String(input.model.modelId),
      }) ?? true
    )
  ) {
    return undefined;
  }

  const refresh: NonNullable<
    ReturnType<typeof createRefreshRuntimeHeadersBeforeModelAttempt>
  > = async (attemptInput) => {
    // Start Plan 的账号鉴权材料按请求刷新，adapter 内部 retry、WebSearch/native tool
    // 请求和标题/compact 等单独模型请求都必须在每个真实请求 attempt 发送前刷新，
    // 不能复用进入 adapter 前的旧材料。
    // 路由身份：主 runtime 报自己的会话；child runtime 拿到的端口由父 runtime 派生
    // （helpers/child-client-ports.ts），把 sessionId 改写成客户端认识的根会话。
    const abortSignal = attemptInput.abortSignal ?? input.abortSignal;
    const sessionScopeLane = normalizeSessionScopeLane(input.sessionScopeLane);
    const allowDetachedToolContinuation =
      typeof input.allowDetachedToolContinuation === "function"
        ? input.allowDetachedToolContinuation(attemptInput.attempt)
        : input.allowDetachedToolContinuation === true;
    const refreshResult = await runtimeHeadersPort.refreshBeforeModelRequest({
      accountAccess: attemptInput.accountAccess,
      routingTokens: attemptInput.routingTokens,
      routingCompatibilityKey: attemptInput.routingCompatibilityKey,
      ...(sessionScopeLane ? { sessionScopeLane } : {}),
      ...(allowDetachedToolContinuation ? { allowDetachedToolContinuation: true } : {}),
      abortSignal,
      modelId: String(input.model.modelId),
      providerId: String(input.model.providerId),
      reason: attemptInput.reason ?? "model-request",
      sessionId: runtime.sessionId,
      traceContext: input.traceContext,
      turnId: input.traceContext.turnId,
    });
    // Host 应答与用户取消可能同拍完成；取消必须先于认证失败归因生效。
    abortSignal?.throwIfAborted();
    if (!refreshResult.headersApplied || !refreshResult.requestAuth) {
      // Host 凭据解析失败发生在物理请求前；保留稳定认证归因，Core 才能在安全边界接管。
      throw new ModelProtocolError(
        ModelErrorCode.ModelRequestAuthMissing,
        "Provider runtime headers were not applied before model request attempt.",
        {
          modelId: String(input.model.modelId),
          providerId: String(input.model.providerId),
          reason: ModelFailureReason.AuthFailed,
          retryable: false,
        },
      );
    }
    runtime.logger?.debug("Provider runtime headers refreshed before model request attempt", {
      ...traceContextToLogContext(input.traceContext),
      attempt: attemptInput.attempt,
      event: "model.request.runtime_headers_refreshed",
      headersApplied: refreshResult.headersApplied,
      module: "core.runtime",
      providerId: String(input.model.providerId),
    });
    return refreshResult;
  };
  refresh.routeApiKeys = runtimeHeadersPort.routeApiKeys;
  return refresh;
}
