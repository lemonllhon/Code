// 解析请求并在异步能力探测、租约建立前固定操作参数，最终权限仍由 Helper 裁决。
import { DEFAULT_CALL_TIMEOUT_MS } from "./broker-client.js";

const BROKER_GET_APP_STATE_TIMEOUT_MS = 30_000;
const ASSISTANT_SELF_NAME_RE = /^lcode[ _-]?(?:dive|desktop[ _-]?assistant)(?:\.exe|\.app)?$/iu;

export function readAssistantPid(options) {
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

export function snapshotActionArguments(rawArgs) {
  return isPlainObject(rawArgs)
    ? {
        ...rawArgs,
        ...Object.fromEntries(
          [
            "target",
            "from_target",
            "to",
            "app_ref",
            "modifiers",
            "coordinate",
            "start_coordinate",
            "from",
          ].flatMap((key) => {
            const value = rawArgs[key];
            if (Array.isArray(value)) return [[key, [...value]]];
            return isPlainObject(value) ? [[key, { ...value }]] : [];
          }),
        ),
      }
    : rawArgs;
}

export function actionPlan(method, args, context, assistantPid) {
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
