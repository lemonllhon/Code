import { randomUUID as createRandomUUID } from "node:crypto";
import { checkActive } from "./producer-control.js";
import { createProducerActions } from "./producer-actions.js";
import { createProducerDiscovery } from "./producer-discovery.js";
import {
  InputReleaseError,
  METHOD_NAMES,
  XA11Y_PRODUCER_METHODS,
  Xa11yProducerError,
  mapXa11yError,
  normalizeMotionOptions,
  producerError,
  requireExactKeys,
  requirePlainObject,
} from "./producer-errors.js";
import { createProducerObserver } from "./producer-observation.js";
import { parseContext, parseParams } from "./producer-params.js";

export { XA11Y_PRODUCER_METHODS, Xa11yProducerError };

async function defaultLoadXa11y() {
  const imported = await import("@crowecawcaw/xa11y");
  // xa11y 0.15.0 是 CommonJS；Node ESM 的具名导出探测不会暴露 inputSim/screenshot。
  // 必须优先读 default，否则真机只看到 App 而动作与截图在运行期才报 undefined。
  return imported.default ?? imported;
}

export function createXa11yProducer(options = {}) {
  const loadXa11y = options.loadXa11y ?? defaultLoadXa11y;
  const platform = options.platform ?? process.platform;
  const makeId = options.randomUUID ?? createRandomUUID;
  const maxElements =
    Number.isSafeInteger(options.maxElements) && options.maxElements > 0
      ? options.maxElements
      : 10_000;
  const motion = normalizeMotionOptions(options);
  const launcher = options.launcher;
  const launchPollAttempts = options.launchPollAttempts ?? 40;
  const launchPollIntervalMs = options.launchPollIntervalMs ?? 250;
  if (
    !Number.isSafeInteger(launchPollAttempts) ||
    launchPollAttempts < 1 ||
    launchPollAttempts > 200
  ) {
    throw producerError("INVALID_REQUEST", "launch poll attempts must be between 1 and 200");
  }
  if (
    !Number.isSafeInteger(launchPollIntervalMs) ||
    launchPollIntervalMs < 0 ||
    launchPollIntervalMs > 5_000
  ) {
    throw producerError("INVALID_REQUEST", "launch poll interval must be between 0 and 5000 ms");
  }
  const snapshots = new Map();
  const baselines = new Map();
  const lifecycle = new AbortController();
  let modulePromise;
  let inputSimPromise;
  let disposed = false;

  async function xa11y() {
    modulePromise ??= Promise.resolve().then(loadXa11y);
    let loaded;
    try {
      loaded = await modulePromise;
    } catch (error) {
      modulePromise = undefined;
      throw mapXa11yError(error, "HELPER_UNAVAILABLE");
    }
    if (!loaded?.App || typeof loaded.App.list !== "function") {
      throw producerError("HELPER_UNAVAILABLE", "xa11y App API is unavailable");
    }
    return loaded;
  }

  async function inputSim() {
    inputSimPromise ??= xa11y().then((module) => {
      if (typeof module.inputSim !== "function") {
        throw producerError("HELPER_UNAVAILABLE", "xa11y inputSim API is unavailable");
      }
      return module.inputSim();
    });
    try {
      return await inputSimPromise;
    } catch (error) {
      inputSimPromise = undefined;
      throw mapXa11yError(error, "HELPER_UNAVAILABLE");
    }
  }

  const discovery = createProducerDiscovery({
    xa11y,
    platform,
    launcher,
    launchPollAttempts,
    launchPollIntervalMs,
    delay: options.delay,
  });

  const observer = createProducerObserver({
    platform,
    xa11y,
    discovery,
    readPointer: options.readPointer,
    snapshots,
    baselines,
    maxElements,
    makeId,
  });

  const actions = createProducerActions({
    inputSim,
    observer,
    discovery,
    motion,
    delay: options.delay,
    pasteAdapter: options.paste,
  });

  function clearSession(context) {
    snapshots.delete(context.key);
    baselines.delete(context.key);
  }

  async function dispatchValidated(method, params, context) {
    switch (method) {
      case "list_apps":
        return discovery.listApps();
      case "list_windows":
        return discovery.listWindows(params);
      case "get_app_state":
        return observer.getAppState(params, context);
      case "left_click":
        return actions.click(params, context);
      case "left_click_drag":
        return actions.drag(params, context);
      case "scroll":
        return actions.scroll(params, context);
      case "type":
        return actions.typeText(params, context);
      case "set_value":
        return actions.semanticElementAction(params, context, "set_value");
      case "select_text":
        return actions.semanticElementAction(params, context, "select_text");
      case "key":
        return actions.key(params, context);
      case "paste":
        return actions.paste(params, context);
      case "perform_action":
        return actions.performAction(params, context);
      case "request_access":
        if (typeof options.requestAccess !== "function") {
          throw producerError("HELPER_UNAVAILABLE", "Helper permission adapter is unavailable");
        }
        try {
          return await options.requestAccess({
            capabilities: params.capabilities,
            context: context.raw,
          });
        } catch (error) {
          throw mapXa11yError(error, "INTERNAL");
        }
      case "stop_computer_control":
        clearSession(context);
        try {
          await options.stop?.({ reason: params.reason, context: context.raw });
        } catch (error) {
          throw mapXa11yError(error, "INTERNAL");
        }
        return { stopped: true };
      default:
        throw producerError("INVALID_REQUEST", "unknown Computer Use method");
    }
  }

  async function dispatch(method, rawParams, rawContext, control) {
    if (disposed) throw producerError("CONTROL_STOPPED", "xa11y producer is disposed");
    if (typeof method !== "string" || !METHOD_NAMES.has(method)) {
      throw producerError("INVALID_REQUEST", "unknown Computer Use method");
    }
    // 参数与 owner context 必须在 native import、权限提示或输入副作用之前完成校验。
    const params = parseParams(method, rawParams);
    const context = {
      ...parseContext(rawContext),
      signal: control?.signal
        ? AbortSignal.any([control.signal, lifecycle.signal])
        : lifecycle.signal,
      deadlineAtMs: control?.deadlineAtMs,
      sent: false,
    };
    checkActive(context);
    try {
      const result = await dispatchValidated(method, params, context);
      checkActive(context);
      if (!disposed) return result;
    } catch (error) {
      // 取消与截止只表示请求不再执行，不能掩盖已按下的键鼠没有确认释放。
      if (error instanceof InputReleaseError) {
        clearSession(context);
        throw error;
      }
      if (!disposed) {
        if (context.signal.aborted || Date.now() >= context.deadlineAtMs) {
          // 观察由窗口代次负责撤销。迟到的取消不能删除其他窗口及新会话的快照。
          if (method !== "get_app_state") clearSession(context);
          context.sent ||= error?.actionSent === true || error?.possiblySent === true;
          checkActive(context);
        }
        if (context.sent && error instanceof Xa11yProducerError && method !== "get_app_state") {
          error.actionSent = true;
          error.retry = "reobserve";
        }
        throw error;
      }
    }
    // Bug 根因：dispose 可能发生在 xa11y 的 App.list/tree/screenshot await 内；旧实现会在
    // 清理完成后继续写回 snapshot 并成功返回。最后一道生命周期栅栏统一拒绝晚完成。
    snapshots.clear();
    baselines.clear();
    throw producerError("CONTROL_STOPPED", "xa11y producer is disposed");
  }

  return {
    dispatch,
    execute(input) {
      const request = requirePlainObject(input, "input");
      requireExactKeys(request, ["method", "params", "context"], "input");
      return dispatch(request.method, request.params, request.context);
    },
    async closeSession(rawContext) {
      if (disposed) return;
      clearSession(parseContext(rawContext));
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      lifecycle.abort();
      snapshots.clear();
      baselines.clear();
      const sim = await inputSimPromise?.catch(() => undefined);
      await Promise.allSettled([sim?.dispose?.(), launcher?.dispose?.()]);
    },
  };
}
