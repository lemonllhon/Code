// Computer Use 产品 runtime 实现：把 14 方法契约经 capability-authenticated broker 转发至独立 Helper。
// 设计约束见 specs/computer-use-open-replacement.md 与 specs/cua-helper-cleanup-and-restructure.md：
// - transport/凭据失败返回占位文案；Helper 已认证的产品错误保留结构化 envelope。
// - 权限结论不缓存：Helper 在副作用发生处重新裁决权限并拥有 snapshot/index。
// - signal 中止不抛 AbortError（桥层会折叠成协议错误丢形状），以失败形状结束。
import { CUA_APP_ASSOCIATIONS_META_KEY } from "../contracts/host-display-contract.js";
import { validateHelperHealth } from "./broker-health.js";
import { DEFAULT_CALL_TIMEOUT_MS } from "./broker-client.js";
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
const ASSISTANT_SELF_NAME_RE = /^lcode[ _-]?(?:dive|desktop[ _-]?assistant)(?:\.exe|\.app)?$/iu;

function readAssistantPid(options) {
  const env = isPlainObject(options?.env) ? options.env : process.env;
  const raw = options?.assistantPid ?? env?.LCODE_DIVE_ASSISTANT_PID;
  const pid =
    typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

function isAssistantSelfRef(ref, assistantPid) {
  if (!isPlainObject(ref)) return false;
  if (assistantPid !== undefined && ref.pid === assistantPid) return true;
  if (typeof ref.bundle_id === "string" && ref.bundle_id.trim().toLowerCase() === "dev.lcode.dive")
    return true;
  return typeof ref.name === "string" && ASSISTANT_SELF_NAME_RE.test(ref.name.trim());
}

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
  if (
    !(error instanceof BrokerError) ||
    (!error.possiblySent && UNAVAILABLE_BROKER_ERROR_CODES.has(error.code))
  ) {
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
    retryable: !error.possiblySent && error.retryable === true,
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

function sessionKey(context) {
  return JSON.stringify(
    [context.workspaceKey, context.sessionId].map((value) =>
      typeof value === "string" ? value.trim() : null,
    ),
  );
}

function actionPlan(method, args, context, assistantPid) {
  // 派发前拦截指向桌面助手自身的读写与键鼠请求；不拦截 LCODE_CUA_LAUNCHER_PID 诊断自检窗。
  if (isPlainObject(args) && isAssistantSelfRef(args.app_ref, assistantPid)) {
    return {
      error: "Control of the desktop assistant itself is not allowed.",
      code: "permission_denied",
    };
  }
  if (method === "get_app_state" && Object.hasOwn(args, "pointer_only")) {
    const ref = args.app_ref;
    // 旧 Helper 可能忽略新字段，强制先协商。不能把指针提问降级成导出整窗内容。
    if (
      args.pointer_only !== true ||
      args.include_screenshot !== false ||
      args.tree_shown_to_model !== false ||
      context.remoteSessionId ||
      context.clientMode !== "desktop-continuous" ||
      context.deliveryKind !== "desktop-continuous" ||
      !Number.isSafeInteger(ref?.pid) ||
      ref.pid <= 0 ||
      !Number.isSafeInteger(ref.window_id) ||
      ref.window_id < 0 ||
      Object.keys(ref).some((key) => key !== "pid" && key !== "window_id") ||
      Object.keys(args).some(
        (key) =>
          !["app_ref", "pointer_only", "include_screenshot", "tree_shown_to_model"].includes(key),
      )
    )
      return { error: "Pointer lookup requires a local, specific window and no media." };
    return {
      features: ["pointerContext"],
      fallback: "Pointer context requires a compatible local Helper.",
    };
  }
  if (
    method === "stop_computer_control" &&
    (!isPlainObject(args) ||
      Object.keys(args).some((key) => key !== "reason") ||
      (args.reason !== undefined && typeof args.reason !== "string"))
  ) {
    return { error: "Invalid Computer Use stop parameters." };
  }
  if (method === "paste") {
    const rich = args.format === "html" || args.format === "md";
    // 旧版只支持向活动控件粘贴。显式目标绝不去掉编号重试，富文本还须同时支持受管剪贴板。
    if (args.target !== undefined) {
      return {
        features: rich ? ["pasteTarget", "richPaste"] : ["pasteTarget"],
        fallback: "Update the local Computer Use Helper to paste into a verified field.",
      };
    }
    if (rich)
      return {
        features: ["richPaste"],
        fallback: "Update the local Computer Use Helper or explicitly choose plain text.",
      };
  }
  if (method === "key") {
    const hold = args.hold_seconds ?? 0;
    const repeat = args.repeat ?? 1;
    if (
      !Number.isFinite(hold) ||
      hold < 0 ||
      !Number.isSafeInteger(repeat) ||
      repeat < 1 ||
      repeat > 100 ||
      hold * repeat > 60
    ) {
      return { error: "Invalid key repeat or total hold exceeds 60 seconds." };
    }
    // 长按超出旧客户端的等待窗口时，断连并不能让旧 Helper 及时松键。先确认可中断。
    const holdMs = Math.ceil(hold * repeat * 1000);
    const timeoutMs = DEFAULT_CALL_TIMEOUT_MS + holdMs;
    if (holdMs >= DEFAULT_CALL_TIMEOUT_MS || repeat > 1) {
      return {
        features: ["interrupt"],
        timeoutMs,
        fallback:
          "Update the local Computer Use Helper to perform interruptible long or repeated keys.",
      };
    }
    return { timeoutMs };
  }
  return {
    timeoutMs:
      method === "get_app_state" ? BROKER_GET_APP_STATE_TIMEOUT_MS : DEFAULT_CALL_TIMEOUT_MS,
  };
}

function isCallToolResult(value) {
  return isPlainObject(value) && Array.isArray(value.content);
}

// 只向调用方交付可读标签。即使回包携带额外的屏幕、字段值或诊断内容也不透传。
function pointerResult(result, ref) {
  const state = result?.structuredContent;
  const hit = state?.pointer;
  if (
    !isCallToolResult(result) ||
    result.isError ||
    !isPlainObject(state) ||
    state.app?.pid !== ref.pid ||
    state.window?.window_id !== ref.window_id ||
    Object.keys(state).some((key) => !["app", "window", "pointer"].includes(key)) ||
    !isPlainObject(hit) ||
    typeof hit.role !== "string" ||
    !hit.role.trim() ||
    /password|secure|protected/iu.test(hit.role) ||
    Object.keys(hit).some((key) => !["role", "name", "description"].includes(key)) ||
    ![hit.role, hit.name, hit.description].every(
      (value) => value === null || (typeof value === "string" && value.length <= 1024),
    )
  ) {
    return brokerProductErrorResult(
      new BrokerError("Pointer context unavailable for this window.", {
        code: "action_unavailable",
      }),
    );
  }
  const structuredContent = {
    app: { pid: ref.pid },
    window: { window_id: ref.window_id },
    pointer: { role: hit.role, name: hit.name, description: hit.description },
  };
  return {
    content: [{ type: "text", text: JSON.stringify(structuredContent) }],
    _meta: { [CUA_APP_ASSOCIATIONS_META_KEY]: { primary: { appKey: "pid:" + ref.pid } } },
    structuredContent,
  };
}

/**
 * 产品执行边界。Helper 在副作用发生处重新裁决权限并拥有 snapshot/index；这里不缓存
 * 权限结论，也不在 RPC 失败时回退到本地驱动，避免 node_repl 成为第二个输入所有者。
 */
export function createBrokerComputerUseRuntime(options = {}) {
  const credentials = readBrokerCredentials(options);
  const assistantPid = readAssistantPid(options);
  const logger = isPlainObject(options?.logger) ? options.logger : undefined;
  const onVisualAction =
    typeof options?.onVisualAction === "function" ? options.onVisualAction : undefined;
  const brokerCall =
    typeof options?.callBrokerMethod === "function" ? options.callBrokerMethod : callBrokerMethod;
  let disposed = false;

  const lifetime = new AbortController();
  const probing = new Map();
  function stopProbes(context) {
    for (const [controller, key] of probing) {
      if (key === sessionKey(context)) controller.abort();
    }
  }

  const call = async (method, params, signal, timeoutMs) => {
    if (disposed || !credentials || signal?.aborted) return undefined;
    try {
      return await brokerCall({
        ...credentials,
        method,
        params,
        signal: signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal,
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
      if (disposed || !credentials || input.signal?.aborted) return unavailableResult();
      const { toolName, signal: requestSignal } = input;
      const context = { ...input.context };
      const rawArgs = input.arguments ?? {};
      // 能力探测跨越异步边界，固定这一请求的目标和窗口，不能在探测后重新读取可变参数。
      const args =
        (toolName === "paste" || toolName === "get_app_state") && isPlainObject(rawArgs)
          ? {
              ...rawArgs,
              ...(isPlainObject(rawArgs.app_ref) ? { app_ref: { ...rawArgs.app_ref } } : {}),
              ...(isPlainObject(rawArgs.target) ? { target: { ...rawArgs.target } } : {}),
            }
          : rawArgs;
      const plan = actionPlan(toolName, args, context, assistantPid);
      if (plan.error)
        return brokerProductErrorResult(
          new BrokerError(plan.error, { code: plan.code ?? "invalid_request" }),
        );
      if (toolName === "stop_computer_control") stopProbes(context);
      if (plan.features) {
        // 能力检测阶段还未把动作交给 Helper，必须防止跨过同一会话已发出的停止指令。
        const controller = new AbortController();
        probing.set(controller, sessionKey(context));
        try {
          const signal = requestSignal
            ? AbortSignal.any([controller.signal, requestSignal])
            : controller.signal;
          const health = validateHelperHealth(await call("broker_info", {}, signal));
          if (disposed || signal.aborted) {
            return brokerProductErrorResult(
              new BrokerError("Computer Use stopped before dispatch.", { code: "controller_busy" }),
            );
          }
          if (!plan.features.every((feature) => health?.features?.includes(feature))) {
            return brokerProductErrorResult(
              new BrokerError(plan.fallback, { code: "action_unavailable" }),
            );
          }
        } finally {
          probing.delete(controller);
        }
      }
      const timeoutMs = plan.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
      if (onVisualAction && isPlainObject(args)) {
        try {
          onVisualAction({ toolName, arguments: args, context });
        } catch (_visualBroadcastError) {
          // 视觉叠加层广播异常不得阻断真实 Computer Use 动作派发。
          void _visualBroadcastError;
        }
      }
      const result = await call(
        "execute",
        {
          method: toolName,
          input: args,
          deadlineAtMs: Date.now() + timeoutMs,
          context,
        },
        requestSignal,
        timeoutMs,
      );
      if (toolName === "get_app_state" && args.pointer_only === true)
        return pointerResult(result, args.app_ref);
      return isCallToolResult(result) ? result : unavailableResult();
    },
    async closeSession(context) {
      if (!isPlainObject(context)) return;
      stopProbes(context);
      await call("close_session", { context });
    },
    async dispose() {
      disposed = true;
      lifetime.abort();
    },
  };
}
