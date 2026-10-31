import {
  DEFAULT_LCODE_MODEL_CONTEXT_BUDGET_STRATEGY,
  LCODE_SESSION_RUNTIME_PREFERENCES_REQUEST_TIMEOUT_MS,
  lcodeProtocolMethods,
  lcodeSessionRuntimePreferencesResultSchema,
  type LCodeProtocolTrace,
  type LCodeSessionRuntimePreferencesScope,
  type LCodeSessionRuntimePreferencesResult,
} from "@lcode/shared";
import type { SessionId, TraceId } from "@lcode/contracts";
import { ProtocolRequestError, type LCodeProtocolAgentServerContext } from "./server-types.js";
export async function requestSessionRuntimePreferences(
  context: LCodeProtocolAgentServerContext,
  sessionId: SessionId,
  scope: LCodeSessionRuntimePreferencesScope,
  trace?: LCodeProtocolTrace,
): Promise<LCodeSessionRuntimePreferencesResult> {
  const startedAt = Date.now();
  // LCodeProtocolTrace.traceId 是协议层的 string；LogContext 需要 branded TraceId，
  // 按本文件既有惯例断言收口，避免多处日志构造重复转换。
  const traceId = trace?.traceId as TraceId | undefined;
  context.logger?.debug("LCode Protocol runtime preferences request started", {
    event: "lcode_protocol.runtime_preferences.request_started",
    module: "bootstrap.lcode_protocol",
    scope,
    sessionId,
    traceId,
  });
  try {
    const result = await context.requestClient(
      lcodeProtocolMethods.sessionRequestRuntimePreferences,
      { sessionId, scope },
      lcodeSessionRuntimePreferencesResultSchema,
      {
        timeoutMs: LCODE_SESSION_RUNTIME_PREFERENCES_REQUEST_TIMEOUT_MS,
        ...(trace ? { trace } : {}),
      },
    );
    context.logger?.debug("LCode Protocol runtime preferences response received", {
      durationMs: Math.max(0, Date.now() - startedAt),
      event: "lcode_protocol.runtime_preferences.response_received",
      module: "bootstrap.lcode_protocol",
      scope,
      sessionId,
      traceId,
    });
    return result;
  } catch (error) {
    const errorCode = error instanceof ProtocolRequestError ? error.code : undefined;
    const errorMessage = error instanceof Error ? error.message : String(error);
    const diagnostic = {
      durationMs: Math.max(0, Date.now() - startedAt),
      errorCode,
      errorMessage,
      event: "lcode_protocol.runtime_preferences.request_failed",
      module: "bootstrap.lcode_protocol",
      scope,
      sessionId,
      traceId,
    };
    if (errorCode === -32022) {
      // 诊断：偏好请求超时发生在 runtime 注册前；记录 session/scope，区分
      // “Host 没收到/没回包”和“恢复过程中其他阶段失败”。
      context.logger?.warn("LCode Protocol runtime preferences request timed out", diagnostic);
    } else if (errorCode !== -32601 && errorCode !== -32020) {
      context.logger?.warn("LCode Protocol runtime preferences request failed", diagnostic);
    } else {
      context.logger?.debug(
        "LCode Protocol runtime preferences compatibility fallback",
        diagnostic,
      );
    }
    if (error instanceof ProtocolRequestError && (error.code === -32601 || error.code === -32020)) {
      // 兼容旧 Host 或无 Host 的纯 CLI 创建路径；Memory 服从产品默认关闭，
      // 增强搜索维持原有默认开启，其他协议/传输错误仍阻止 runtime 创建。
      return {
        askUserQuestionAutoResolutionEnabled: true,
        memoryEnabled: false,
        modelContextBudgetStrategy: DEFAULT_LCODE_MODEL_CONTEXT_BUDGET_STRATEGY,
        nativeSearchEnhancementsEnabled: true,
        sessionRecallEnabled: false,
      };
    }
    throw error;
  }
}
