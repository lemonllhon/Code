// Computer Use 产品 runtime 实现：把 14 方法契约经 capability-authenticated broker 转发至独立 Helper。
// 设计约束见 specs/computer-use-open-replacement.md 与 specs/cua-helper-cleanup-and-restructure.md：
// - transport/凭据失败返回占位文案；Helper 已认证的产品错误保留结构化 envelope。
// - 权限结论不缓存：Helper 在副作用发生处重新裁决权限并拥有 snapshot/index。
// - signal 中止不抛 AbortError（桥层会折叠成协议错误丢形状），以失败形状结束。
import {
  BROKER_CAPABILITY_ENV,
  BROKER_GENERATION_ENV,
  BROKER_SOCKET_ENV,
  BrokerError,
  callBrokerMethod,
} from "./broker.js";

export const UNAVAILABLE_TEXT = "Computer Use is not available in this build.";

function unavailableResult() {
  return { content: [{ type: "text", text: UNAVAILABLE_TEXT }], isError: true };
}

const UNAVAILABLE_BROKER_ERROR_CODES = new Set(["aborted", "invalid_response", "unavailable"]);
const BROKER_GET_APP_STATE_TIMEOUT_MS = 30_000;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function warn(logger, message, meta) {
  // logger 结构兼容 @lcode/contracts 的 Logger（warn(message, context)），全可选、缺省零日志。
  try {
    logger?.warn?.(message, meta);
  } catch {
    // 日志通道自身失败不得影响 execute 的失败形状返回。
  }
}

function brokerProductErrorResult(error) {
  if (!(error instanceof BrokerError) || UNAVAILABLE_BROKER_ERROR_CODES.has(error.code)) {
    return undefined;
  }
  // 根因：此前把 Helper 已认证返回的 APP_NOT_FOUND 等业务错误和“根本没有 runtime”混为一谈，
  // 导致已完整打包的产品谎报 build unavailable。结构化文本沿用 SDK 既有 error envelope 读取面。
  const envelope = {
    code: error.code,
    message: error.message,
    ...(error.details === undefined ? {} : { details: error.details }),
    action_sent: error.possiblySent === true,
    dispatch_status: error.possiblySent === true ? "possibly_sent" : "not_sent",
    retryable: error.retryable === true,
  };
  try {
    return {
      content: [{ type: "text", text: JSON.stringify(envelope) }],
      isError: true,
    };
  } catch {
    return undefined;
  }
}

function readBrokerCredentials(options) {
  const env = isPlainObject(options?.env) ? options.env : process.env;
  const trimCredential = (value) => (typeof value === "string" ? value.trim() : undefined);
  const socketPath =
    trimCredential(options?.brokerSocketPath) ?? trimCredential(env?.[BROKER_SOCKET_ENV]);
  // 本项目既有 Host 把 plugin authority 与 socket 成对定向注入 node_repl；专用变量仅作为
  // 向前兼容入口，不能要求两份 secret 同时存在，否则已发布的 Host 会永久 fail closed。
  const capability =
    trimCredential(options?.brokerCapability) ??
    trimCredential(env?.[BROKER_CAPABILITY_ENV]) ??
    trimCredential(env?.LCODE_CUA_PLUGIN_AUTHORITY);
  let configuredGeneration = options?.brokerGeneration;
  if (configuredGeneration === undefined) {
    try {
      configuredGeneration = Number(env?.[BROKER_GENERATION_ENV] ?? 0);
    } catch {
      // 根因：运行时边界接收 unknown；Symbol 等值不能交给 Number，否则会在 fail-closed 前抛出。
      return undefined;
    }
  }
  if (
    !socketPath ||
    !capability ||
    !Number.isSafeInteger(configuredGeneration) ||
    configuredGeneration < 0
  ) {
    return undefined;
  }
  return { socketPath, capability, generation: configuredGeneration };
}

function isCallToolResult(value) {
  return isPlainObject(value) && Array.isArray(value.content);
}

/**
 * 产品执行边界。Helper 在副作用发生处重新裁决权限并拥有 snapshot/index；这里不缓存
 * 权限结论，也不在 RPC 失败时回退到本地驱动，避免 node_repl 成为第二个输入所有者。
 */
export function createBrokerComputerUseRuntime(options = {}) {
  const credentials = readBrokerCredentials(options);
  const logger = isPlainObject(options?.logger) ? options.logger : undefined;
  const brokerCall =
    typeof options?.callBrokerMethod === "function" ? options.callBrokerMethod : callBrokerMethod;
  let disposed = false;

  const call = async (method, params, signal, timeoutMs) => {
    if (disposed || !credentials || signal?.aborted) return undefined;
    try {
      return await brokerCall({
        ...credentials,
        method,
        params,
        signal,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      });
    } catch (error) {
      warn(logger, "Computer Use Helper broker request failed", {
        method,
        error: error instanceof Error ? error.message : String(error),
      });
      return brokerProductErrorResult(error);
    }
  };

  return {
    async execute(input) {
      if (
        !isPlainObject(input) ||
        typeof input.toolName !== "string" ||
        !input.toolName.trim() ||
        !isPlainObject(input.context) ||
        input.context.runtimeScope !== "main"
      ) {
        return unavailableResult();
      }
      const result = await call(
        "execute",
        {
          method: input.toolName,
          input: input.arguments ?? {},
          context: input.context,
        },
        input.signal,
        // Bug 根因：producer 的应用启动就绪预算约 10 秒，broker 旧缺省 5 秒会先断开，
        // 把仍在正常启动的应用伪报为 TIMEOUT。只放宽观察，不拖慢动作、健康检查和关闭路径。
        input.toolName === "get_app_state" ? BROKER_GET_APP_STATE_TIMEOUT_MS : undefined,
      );
      return isCallToolResult(result) ? result : unavailableResult();
    },
    async closeSession(context) {
      if (!isPlainObject(context)) return;
      await call("close_session", { context });
    },
    async dispose() {
      disposed = true;
    },
  };
}
