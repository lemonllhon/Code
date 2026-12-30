import { getHelperFeatures } from "../contracts/helper-features.js";
import { createHelperInputQueue } from "./helper-input-queue.js";
import { timingSafeEqual } from "node:crypto";
import { CuaHelperError } from "../broker/broker-protocol.js";
import {
  OFFICIAL_CUA_FRAME_INTEGRITY_META_KEY,
  OFFICIAL_CUA_FRAME_MODEL_CONTENT_PROTECTION,
  readRasterEnvelopeIdentity,
} from "../contracts/frame-contract.js";
import { CUA_APP_ASSOCIATIONS_META_KEY } from "../contracts/host-display-contract.js";
import { hasControlCharacter, isPlainHelperObject } from "./helper-args.js";
import { Xa11yProducerError } from "./producer/xa11y-producer.js";

const PRODUCER_ERROR_CODES = Object.freeze({
  PERMISSION_DENIED: "permission_denied",
  INVALID_REQUEST: "invalid_request",
  APP_NOT_FOUND: "app_not_found",
  APP_NOT_READY: "app_not_ready",
  LAUNCH_FAILED: "launch_failed",
  AMBIGUOUS_APP: "ambiguous_app",
  INVALID_APP: "invalid_request",
  ELEMENT_UNAVAILABLE: "element_unavailable",
  STALE_STATE: "element_unavailable",
  NOT_SETTABLE: "not_settable",
  NOT_SELECTABLE: "not_selectable",
  ACTION_UNAVAILABLE: "action_unavailable",
  FOREGROUND_REQUIRED: "foreground_required",
  CONTROL_STOPPED: "controller_busy",
  HELPER_UNAVAILABLE: "broker_unavailable",
  TIMEOUT: "timeout",
  STRUCTURED_STATE_UNAVAILABLE: "element_unavailable",
  INTERNAL: "internal",
});

function equalCapability(actual, expected) {
  if (typeof actual !== "string") return false;
  const actualBytes = Buffer.from(actual, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

function appIdentity(app) {
  if (!isPlainHelperObject(app)) return undefined;
  const pid = Number.isSafeInteger(app.pid) && app.pid > 0 ? app.pid : undefined;
  const bundleId = typeof app.bundle_id === "string" && app.bundle_id ? app.bundle_id : undefined;
  const name = typeof app.name === "string" && app.name ? app.name : undefined;
  const appKey = bundleId ?? (pid === undefined ? undefined : `pid:${pid}`);
  if (!appKey) return undefined;
  return { appKey, ...(name ? { displayName: name } : {}) };
}

function appAssociations(method, value) {
  if (method === "list_apps" && Array.isArray(value)) {
    const items = value.map(appIdentity).map((identity) => identity ?? null);
    return { items };
  }
  const state = isPlainHelperObject(value?.state) ? value.state : value;
  const primary = appIdentity(state?.app);
  return primary ? { primary } : undefined;
}

function frameAppRef(state) {
  if (!isPlainHelperObject(state) || !isPlainHelperObject(state.app)) return undefined;
  const app = state.app;
  const appRef =
    Number.isSafeInteger(app.pid) && app.pid > 0
      ? { pid: app.pid }
      : typeof app.bundle_id === "string" && app.bundle_id.length > 0
        ? { bundle_id: app.bundle_id }
        : typeof app.name === "string" && app.name.length > 0
          ? { name: app.name }
          : undefined;
  if (!appRef) return undefined;
  const windowId = isPlainHelperObject(state.window) ? state.window.window_id : undefined;
  return Number.isSafeInteger(windowId) && windowId >= 0
    ? { ...appRef, window_id: windowId }
    : appRef;
}

function createFrameBlocks(screenshot, state) {
  if (!isPlainHelperObject(screenshot)) return undefined;
  const { data, width, height, frame_id: frameId } = screenshot;
  if (
    typeof data !== "string" ||
    data.length === 0 ||
    !Number.isSafeInteger(width) ||
    width <= 0 ||
    !Number.isSafeInteger(height) ||
    height <= 0 ||
    typeof frameId !== "string" ||
    frameId.length === 0
  ) {
    return undefined;
  }
  const mimeType = screenshot.mime_type === "image/png" ? screenshot.mime_type : undefined;
  if (!mimeType) return undefined;
  const envelope = readRasterEnvelopeIdentity({ width, height, mimeType });
  if (!envelope) return undefined;
  const appRef = frameAppRef(state);
  const officialRef = {
    type: "lcode_cua_frame_ref",
    schemaVersion: 1,
    authority: "lcode.cua/open-frame/xa11y-helper",
    frameId,
    contentProtection: OFFICIAL_CUA_FRAME_MODEL_CONTENT_PROTECTION,
    mimeType,
    width,
    height,
    envelopeAlgorithm: envelope.algorithm,
    ...(appRef ? { appRef } : {}),
  };
  return {
    content: [
      { type: "image", data, mimeType },
      { type: "text", text: JSON.stringify(officialRef) },
      {
        type: "text",
        text: JSON.stringify({
          image_ref: { frame_id: frameId, mime_type: mimeType, width, height },
        }),
      },
    ],
    integrity: {
      contentProtection: OFFICIAL_CUA_FRAME_MODEL_CONTENT_PROTECTION,
      envelopeAlgorithm: envelope.algorithm,
    },
  };
}

function withoutScreenshot(value) {
  if (!isPlainHelperObject(value) || !Object.hasOwn(value, "screenshot")) return value;
  const { screenshot: _screenshot, mode, ...rest } = value;
  return { ...rest, ...(mode ? { mode, snapshot_mode: mode } : {}) };
}

export function projectProducerResult(method, value) {
  const state = isPlainHelperObject(value?.state) ? value.state : value;
  const frame = createFrameBlocks(state?.screenshot, state);
  const structuredValue = isPlainHelperObject(value?.state)
    ? { ...value, state: withoutScreenshot(value.state) }
    : withoutScreenshot(value);
  const structuredContent =
    isPlainHelperObject(structuredValue) && structuredValue.mode
      ? { ...structuredValue, snapshot_mode: structuredValue.mode }
      : structuredValue;
  const content = frame?.content ?? [
    { type: "text", text: JSON.stringify(value === undefined ? null : value) },
  ];
  const associations = appAssociations(method, value);
  const meta = {
    ...(frame ? { [OFFICIAL_CUA_FRAME_INTEGRITY_META_KEY]: frame.integrity } : {}),
    ...(associations ? { [CUA_APP_ASSOCIATIONS_META_KEY]: associations } : {}),
  };
  return {
    content,
    ...(structuredContent !== undefined ? { structuredContent } : {}),
    ...(Object.keys(meta).length > 0 ? { _meta: meta } : {}),
  };
}

function producerError(error) {
  if (!(error instanceof Xa11yProducerError)) return error;
  return new CuaHelperError(error.message, {
    code: PRODUCER_ERROR_CODES[error.code] ?? "internal",
    details: error.details,
    possiblySent: error.actionSent,
    retryable: error.retry === "retry",
  });
}

function trustedCaptureFromResult(method, input, value, context) {
  if (
    method !== "get_app_state" ||
    !isPlainHelperObject(input) ||
    input.include_screenshot !== true ||
    !isPlainHelperObject(context)
  ) {
    return undefined;
  }
  const sessionId =
    typeof context.sessionId === "string" && context.sessionId.trim() === context.sessionId
      ? context.sessionId
      : undefined;
  const turnId =
    typeof context.turnId === "string" && context.turnId.trim() === context.turnId
      ? context.turnId
      : undefined;
  const state = isPlainHelperObject(value?.state) ? value.state : value;
  const screenshot = isPlainHelperObject(state?.screenshot) ? state.screenshot : undefined;
  if (!sessionId || !turnId || !isPlainHelperObject(state) || !screenshot) return undefined;
  const frameId = screenshot.frame_id;
  if (
    typeof frameId !== "string" ||
    frameId.length === 0 ||
    (state.frame_id !== undefined && state.frame_id !== frameId)
  ) {
    return undefined;
  }
  const rawTitle =
    (isPlainHelperObject(state.window) && typeof state.window.title === "string"
      ? state.window.title
      : undefined) ??
    (isPlainHelperObject(state.app) && typeof state.app.name === "string"
      ? state.app.name
      : undefined);
  const title =
    typeof rawTitle === "string" &&
    rawTitle.length > 0 &&
    Buffer.byteLength(rawTitle, "utf8") <= 256 &&
    !hasControlCharacter(rawTitle) &&
    rawTitle.trim() === rawTitle
      ? rawTitle
      : undefined;
  return {
    sessionId,
    turnId,
    frameId,
    mimeType: screenshot.mime_type,
    data: screenshot.data,
    width: screenshot.width,
    height: screenshot.height,
    ...(title ? { title } : {}),
  };
}

export function createHelperBackend(options) {
  const { capability, generation, producer } = options;
  let disposed = false;
  const queue = createHelperInputQueue(options.withDeviceLease);
  return {
    authorize(request) {
      const authorized =
        !disposed &&
        request.generation === generation &&
        equalCapability(request.capability, capability);
      if (authorized) options.onActivity?.();
      return authorized;
    },
    ping() {
      options.onActivity?.();
      return { ok: true };
    },
    broker_info() {
      options.onActivity?.();
      return {
        bundleId: options.bundleId ?? null,
        pid: process.pid,
        ...getHelperFeatures(options.desktopStatus?.()),
      };
    },
    permission_status(params, context) {
      if (params?.probeInput === true) {
        if (context?.anonymous !== false) {
          throw new CuaHelperError("Input probe requires authorization.", {
            code: "not_authorized",
          });
        }
        return options.inputProbe?.() ?? {};
      }
      const probeScreenCapture = params?.probeScreenCapture === true;
      // 权限面板的默认查询可匿名读取。真实抓屏必须经过 broker 验证的 capability 和 generation。
      if (probeScreenCapture && context?.anonymous !== false) {
        throw new CuaHelperError("Screen capture probe requires authorization.", {
          code: "not_authorized",
        });
      }
      options.onActivity?.();
      return (
        options.permissionStatus?.({ probeScreenCapture }) ?? {
          available: !disposed,
          platform: process.platform,
        }
      );
    },
    async execute(params, context) {
      options.onActivity?.();
      if (disposed)
        throw new CuaHelperError("Computer Use Helper is stopped.", { code: "controller_busy" });
      if (!isPlainHelperObject(params) || !isPlainHelperObject(params.context)) {
        throw new CuaHelperError("Computer Use execute request is invalid.", {
          code: "invalid_request",
        });
      }
      try {
        const run = async (control) => {
          const value = await producer.dispatch(
            params.method,
            params.input,
            params.context,
            control,
          );
          const capture = trustedCaptureFromResult(
            params.method,
            params.input,
            value,
            params.context,
          );
          if (capture && typeof options.onTrustedCapture === "function") {
            try {
              await options.onTrustedCapture(capture);
            } catch (error) {
              // PiP 是旁路展示；presenter 故障必须回滚其状态，但不能让真实读屏结果失败。
              try {
                await options.onPipError?.(error);
              } catch {
                // 故障清理和诊断同样属于 PiP 旁路，不能反向改变 broker 的观测结果。
              }
            }
          }
          // 仅在受管接管请求上签发本轮回执。队列还会等待释放并让释放异常优先于成功。
          const receipt =
            params.method === "stop_computer_control" &&
            params.takeover === true &&
            value?.stopped === true
              ? { stopped: true, released: true, turn_id: params.context.turnId }
              : value;
          return { result: projectProducerResult(params.method, receipt), responseMeta: {} };
        };
        if (params.method === "stop_computer_control")
          return await queue.interrupt(params.context, run, params);
        return await queue.enqueue(params, context?.connectionSignal, run);
      } catch (error) {
        throw producerError(error);
      }
    },
    async close_session(params) {
      options.onActivity?.();
      try {
        return await queue.interrupt(params?.context, async () => {
          await producer.closeSession(params.context);
          return { closed: true };
        });
      } catch (error) {
        throw producerError(error);
      }
    },
    shutdown() {
      options.onActivity?.();
      options.requestShutdown?.();
      return { shuttingDown: true };
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      await queue.dispose();
      await producer.dispose();
    },
  };
}
