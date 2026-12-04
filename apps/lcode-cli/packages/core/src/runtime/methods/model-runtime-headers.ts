import { traceContextToLogContext } from "../deps.js";
import type { ModelRequestAuth } from "@lcode/contracts";
import { ModelErrorCode, ModelFailureReason, ModelProtocolError } from "@lcode/contracts";
import type { LCodeModelAccountAccess } from "@lcode/shared";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import type { Model, ModelInputMessage, TraceContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";

const MAX_SESSION_SCOPE_LANE_LENGTH = 128;

function normalizeSessionScopeLane(lane: string | undefined): string | undefined {
  const trimmed = lane?.trim();
  return trimmed ? trimmed.slice(0, MAX_SESSION_SCOPE_LANE_LENGTH) : undefined;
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
  if (!sourceEntries?.length || messages.length === 0) return false;
  let index = messages.length - 1;
  while (index >= 0) {
    const role = messages[index]?.role;
    if (role === "assistant") return false;
    if (role === "tool") break;
    index -= 1;
  }
  if (index < 0) return false;
  let sawTool = false;
  while (index >= 0 && messages[index]?.role === "tool") {
    sawTool = true;
    const entry = sourceEntries[index];
    if (entry?.metadata?.compactProvenance !== "preserved_tail") {
      return false;
    }
    index -= 1;
  }
  return sawTool;
}

export function createRefreshRuntimeHeadersBeforeModelAttempt(
  runtime: AgentRuntimeInternal,
  input: {
    abortSignal?: AbortSignal;
    allowDetachedToolContinuation?: boolean;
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
    const refreshResult = await runtimeHeadersPort.refreshBeforeModelRequest({
      accountAccess: attemptInput.accountAccess,
      routingTokens: attemptInput.routingTokens,
      routingCompatibilityKey: attemptInput.routingCompatibilityKey,
      ...(sessionScopeLane ? { sessionScopeLane } : {}),
      ...(input.allowDetachedToolContinuation ? { allowDetachedToolContinuation: true } : {}),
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
