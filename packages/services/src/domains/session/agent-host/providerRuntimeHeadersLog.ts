import type { LCodeProviderRuntimeHeadersRequestParams } from "@lcode/shared";

/** 构造 provider runtime headers 的脱敏日志上下文（仅含非敏感路由与会话元字段）。 */
export function buildProviderRuntimeHeadersLogContext(
  request: LCodeProviderRuntimeHeadersRequestParams,
  workspaceKey: string,
  options: { includeTurnAndPath?: boolean; workspacePath?: string } = {},
): Record<string, unknown> {
  const invocation = request.routingInvocation;
  return {
    modelId: request.modelSelection.modelId,
    providerId: request.providerId,
    requestId: request.requestId,
    sessionId: request.sessionId,
    ...(options.includeTurnAndPath ? { turnId: request.turnId ?? null } : {}),
    ...(invocation?.sessionScopeLane ? { sessionScopeLane: invocation.sessionScopeLane } : {}),
    ...(invocation?.allowDetachedToolContinuation ? { allowDetachedToolContinuation: true } : {}),
    workspaceKey,
    ...(options.includeTurnAndPath && options.workspacePath !== undefined
      ? { workspacePath: options.workspacePath }
      : {}),
  };
}
