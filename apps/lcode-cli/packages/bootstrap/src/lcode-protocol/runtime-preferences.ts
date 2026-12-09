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

const MAX_TRACE_PREFERENCE_ENTRIES = 32;

const inFlightPreferencesByContext = new WeakMap<
  LCodeProtocolAgentServerContext,
  Map<string, Promise<LCodeSessionRuntimePreferencesResult>>
>();
const tracePreferencesByContext = new WeakMap<
  LCodeProtocolAgentServerContext,
  Map<string, Promise<LCodeSessionRuntimePreferencesResult>>
>();

function getContextMap(
  store: WeakMap<
    LCodeProtocolAgentServerContext,
    Map<string, Promise<LCodeSessionRuntimePreferencesResult>>
  >,
  context: LCodeProtocolAgentServerContext,
): Map<string, Promise<LCodeSessionRuntimePreferencesResult>> {
  let map = store.get(context);
  if (!map) {
    map = new Map();
    store.set(context, map);
  }
  return map;
}

/**
 * 请求会话运行期偏好，合并同一 `(context, sessionId, scope)` 的并发在途请求，
 * 并在同一命令轮次 `traceId` 内复用成功结果（避免单条远端用户消息跨 SSH 连续往返 4 次 `user-execution` 查询）；
 * 跨轮次（新 `traceId` 或未携带 `traceId`）始终向 Host 拉取最新权威设置。
 */
export async function requestSessionRuntimePreferences(
  context: LCodeProtocolAgentServerContext,
  sessionId: SessionId,
  scope: LCodeSessionRuntimePreferencesScope,
  trace?: LCodeProtocolTrace,
): Promise<LCodeSessionRuntimePreferencesResult> {
  const normalizedTraceId = trace?.traceId?.trim();
  const traceMap = normalizedTraceId
    ? getContextMap(tracePreferencesByContext, context)
    : undefined;
  const traceKey = normalizedTraceId ? `${sessionId}\0${scope}\0${normalizedTraceId}` : undefined;
  if (traceMap && traceKey) {
    const cachedForTrace = traceMap.get(traceKey);
    if (cachedForTrace) {
      return cachedForTrace;
    }
  }

  const inFlightMap = getContextMap(inFlightPreferencesByContext, context);
  const inFlightKey = `${sessionId}\0${scope}`;
  const existingFlight = inFlightMap.get(inFlightKey);
  if (existingFlight) {
    if (traceMap && traceKey) {
      traceMap.set(traceKey, existingFlight);
      while (traceMap.size > MAX_TRACE_PREFERENCE_ENTRIES) {
        const oldest = traceMap.keys().next().value;
        if (oldest === undefined) break;
        traceMap.delete(oldest);
      }
      void existingFlight.catch(() => {
        if (traceMap.get(traceKey) === existingFlight) traceMap.delete(traceKey);
      });
    }
    return existingFlight;
  }

  const flight = executeSessionRuntimePreferencesRequest(context, sessionId, scope, trace).finally(
    () => {
      if (inFlightMap.get(inFlightKey) === flight) {
        inFlightMap.delete(inFlightKey);
      }
    },
  );
  inFlightMap.set(inFlightKey, flight);

  if (traceMap && traceKey) {
    traceMap.set(traceKey, flight);
    while (traceMap.size > MAX_TRACE_PREFERENCE_ENTRIES) {
      const oldest = traceMap.keys().next().value;
      if (oldest === undefined) break;
      traceMap.delete(oldest);
    }
    void flight.catch(() => {
      if (traceMap.get(traceKey) === flight) traceMap.delete(traceKey);
    });
  }

  return flight;
}

async function executeSessionRuntimePreferencesRequest(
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
