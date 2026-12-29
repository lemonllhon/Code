export const XA11Y_PRODUCER_METHODS = Object.freeze([
  "list_apps",
  "list_windows",
  "get_app_state",
  "left_click",
  "left_click_drag",
  "scroll",
  "type",
  "set_value",
  "select_text",
  "key",
  "paste",
  "perform_action",
  "request_access",
  "stop_computer_control",
]);

export const METHOD_NAMES = new Set(XA11Y_PRODUCER_METHODS);
export const MAX_WINDOWS_PID = 0x7fffffff;
export const APP_DISCOVERY_HINT =
  "Call list_apps({}) in the current control desktop and use a fresh app_ref: { pid }.";
export const TREE_UNAVAILABLE_REASON = "accessibility_tree_unavailable";

export class Xa11yProducerError extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.name = "Xa11yProducerError";
    this.code = code;
    this.actionSent = options.actionSent === true;
    this.retry = options.retry ?? "never";
    if (options.details !== undefined) this.details = options.details;
  }
}

// 释放失败意味着按键状态未知。只携带设备类别，避免把按键内容和原生异常带进响应。
export class InputReleaseError extends Xa11yProducerError {
  constructor(keyboard, pointer) {
    super(
      "INTERNAL",
      "Unable to confirm keyboard or mouse release. Check the input state before continuing.",
      {
        actionSent: true,
        retry: "never",
        details: { reason: "input_release_failed", keyboard, pointer },
      },
    );
  }
}

export function producerError(code, message, options) {
  return new Xa11yProducerError(code, message, options);
}

export function mapXa11yError(error, fallbackCode, actionSent = false) {
  if (error instanceof Xa11yProducerError) return error;
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : String(error);
  if (name === "PermissionDeniedError" || name === "AccessibilityNotEnabledError") {
    return producerError("PERMISSION_DENIED", message, { actionSent: false, retry: "never" });
  }
  if (name === "SelectorNotMatchedError") {
    return producerError("ELEMENT_UNAVAILABLE", message, {
      actionSent: false,
      retry: "reobserve",
    });
  }
  if (name === "ActionNotSupportedError" || name === "InvalidActionDataError") {
    return producerError("ACTION_UNAVAILABLE", message, { actionSent: false, retry: "reobserve" });
  }
  if (name === "TimeoutError") {
    return producerError("TIMEOUT", message, { actionSent, retry: "retry" });
  }
  return producerError(fallbackCode, message || "xa11y operation failed", {
    actionSent,
    retry: actionSent ? "reobserve" : "never",
  });
}

export function normalizeMotionOptions(options) {
  const profile = options.motionProfile ?? "instant";
  if (profile !== "instant" && profile !== "smooth") {
    throw producerError("INVALID_REQUEST", "motion profile must be instant or smooth");
  }
  const durationMs = options.motionDurationMs ?? 160;
  if (!Number.isFinite(durationMs) || durationMs < 0 || durationMs > 5_000) {
    throw producerError("INVALID_REQUEST", "motion duration must be between 0 and 5000 ms");
  }
  const segmentPixels = options.motionSegmentPixels ?? 80;
  if (!Number.isFinite(segmentPixels) || segmentPixels <= 0) {
    throw producerError("INVALID_REQUEST", "motion segment size must be positive");
  }
  const maxSegments = options.motionMaxSegments ?? 24;
  if (!Number.isSafeInteger(maxSegments) || maxSegments < 2 || maxSegments > 120) {
    throw producerError("INVALID_REQUEST", "motion max segments must be between 2 and 120");
  }
  return { profile, durationMs, segmentPixels, maxSegments };
}

export function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function requirePlainObject(value, label) {
  if (!isPlainObject(value)) throw producerError("INVALID_REQUEST", `${label} must be an object`);
  return value;
}

export function requireExactKeys(value, allowed, label) {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw producerError("INVALID_REQUEST", `${label} contains unknown fields`);
  }
}
