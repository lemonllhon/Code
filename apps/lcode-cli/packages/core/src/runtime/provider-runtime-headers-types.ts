import type { ModelRequestAuth } from "@lcode/contracts";
import type { LCodeModelAccountAccess } from "@lcode/shared";
import type { SessionId, TraceContext, TurnId } from "./deps.js";

/**
 * 每次模型请求前刷新账号鉴权头与路由元数据的端口。
 *
 * 入参的 sessionId 必须能路由到客户端持有的会话。child runtime 的账本身份不能
 * 直接用于客户端请求，否则客户端无法找到会话并返回响应，首个模型请求会一直等待。
 * 子 runtime 通过 deriveChildClientPorts 派生端口，将请求路由到父端口绑定的客户端会话。
 */
export interface ProviderRuntimeHeadersPort {
  routeApiKeys?: boolean;
  shouldRefreshBeforeModelRequest?(input: { providerId: string; modelId: string }): boolean;
  refreshBeforeModelRequest(input: {
    routingTokens?: {
      input?: number;
      output?: number;
      total?: number;
      quality: "bound" | "estimated";
    };
    routingCompatibilityKey?: string;
    /** 非主对话辅助请求通道（如 compact、标题、记忆、工具内部调用），用于隔离供应商会话态。 */
    sessionScopeLane?: string;
    /** 仅当压缩边界保留尾部工具结果时为 true，允许无活跃 CLI 租约时重建受检历史。 */
    allowDetachedToolContinuation?: boolean;
    accountAccess?: LCodeModelAccountAccess;
    abortSignal?: AbortSignal;
    modelId: string;
    providerId: string;
    reason: "model-request";
    sessionId: SessionId;
    traceContext: TraceContext;
    turnId?: TurnId;
  }): Promise<{
    headersApplied: boolean;
    requestAuth?: ModelRequestAuth;
  }>;
}
