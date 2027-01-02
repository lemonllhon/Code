/* eslint-disable max-lines -- 保留外部插件的协议文件边界，便于与独立目录逐文件核对。 */
// Adapted from the supplied lemon-codex-x 0.1.0 (MIT) for Lemon Codex.
import crypto from "node:crypto";
import {
  ASB_GRPC_URL,
  CHATGPT_CODEX_IMAGES_EDIT_URL,
  CHATGPT_CODEX_IMAGES_GEN_URL,
  CODEX_ORIGINATOR,
  CODEX_PRODUCT_SKU,
  CODEX_USER_AGENT,
  DEFAULT_IMAGE_MODEL_ID,
  DEFAULT_MODELS,
  DISPLAY_PREFIX,
  MAX_MODEL_CONTEXT_WINDOW,
  MAX_TOOL_OUTPUT_CHARS,
  RPC_METHODS,
  VALID_EFFORTS,
  clampEffortForModel,
  getMaxModelContextWindow,
  normalizeEffort,
  normalizeModelContextWindow,
  normalizeServiceTier,
} from "./constants.mjs";
function sanitizeUpstreamAccountId(raw) {
  return typeof raw === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(raw) ? raw : "";
}

export function credPrincipalKey(cred) {
  return cred.principalKey;
}

export function extractCodexErrorInfo(errObj) {
  if (!errObj || typeof errObj !== "object") return "";
  const info = errObj.codexErrorInfo ?? errObj.codex_error_info ?? errObj.errorInfo;
  if (typeof info === "string") return info;
  if (info && typeof info === "object") {
    if (typeof info.string === "string" && info.string.trim()) return info.string.trim();
    const keys = Object.keys(info);
    if (keys.length > 0) return keys[0];
  }
  return "";
}

function inferHttpStatusFromErrorMeta(type, code) {
  const t = String(type || "").toLowerCase();
  const c = String(code || "").toLowerCase();
  if (
    t === "invalid_request_error" ||
    c === "invalid_json_schema" ||
    c === "invalid_value" ||
    c === "missing_required_parameter" ||
    c === "invalid_function_parameters" ||
    c === "context_length_exceeded"
  ) {
    return 400;
  }
  if (t === "authentication_error" || c === "invalid_api_key" || c === "token_revoked") return 401;
  if (t === "permission_error" || c === "permission_denied") return 403;
  if (t === "not_found_error" || c === "not_found") return 404;
  if (t === "rate_limit_error" || c === "rate_limit_exceeded") return 429;
  if (t === "overloaded_error" || c === "server_overloaded") return 503;
  return undefined;
}

function tryParseEmbeddedJsonObject(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {}
  }
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {}
  }
  return null;
}

/**
 * Unwraps OpenAI-style JSON error envelopes that Codex Cloud ASB serializes inside
 * notification.error / turn.error.message strings, preserving HTTP status, type, code, param, and message.
 */
export function parseEmbeddedUpstreamError(errOrMsg) {
  const candidates = [];
  if (typeof errOrMsg === "string") {
    candidates.push(errOrMsg);
  } else if (errOrMsg && typeof errOrMsg === "object") {
    if (typeof errOrMsg.message === "string") candidates.push(errOrMsg.message);
    if (typeof errOrMsg.body === "string") candidates.push(errOrMsg.body);
    if (errOrMsg.body && typeof errOrMsg.body === "object") {
      if (typeof errOrMsg.body.error?.message === "string")
        candidates.push(errOrMsg.body.error.message);
      if (typeof errOrMsg.body.message === "string") candidates.push(errOrMsg.body.message);
      if (errOrMsg.body.error && typeof errOrMsg.body.error === "object")
        candidates.push(errOrMsg.body);
    }
    if (errOrMsg.error && typeof errOrMsg.error === "object") {
      if (typeof errOrMsg.error.message === "string") candidates.push(errOrMsg.error.message);
      candidates.push(errOrMsg);
    }
  }

  for (const cand of candidates) {
    const obj = typeof cand === "string" ? tryParseEmbeddedJsonObject(cand) : cand;
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue;
    const inner =
      obj.error && typeof obj.error === "object" && !Array.isArray(obj.error) ? obj.error : obj;
    const rawStatus = Number(obj.status ?? obj.httpStatus ?? inner.status ?? inner.httpStatus ?? 0);
    const type =
      typeof inner.type === "string" && inner.type && inner.type !== "error"
        ? inner.type
        : typeof obj.type === "string" && obj.type && obj.type !== "error"
          ? obj.type
          : "";
    const code =
      typeof inner.code === "string" && inner.code
        ? inner.code
        : typeof obj.code === "string" && obj.code
          ? obj.code
          : "";
    const param =
      typeof inner.param === "string" && inner.param
        ? inner.param
        : typeof obj.param === "string" && obj.param
          ? obj.param
          : "";
    const message =
      typeof inner.message === "string" && inner.message
        ? inner.message
        : typeof obj.message === "string" && obj.message
          ? obj.message
          : "";
    const explicitStatus =
      Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < 600 ? rawStatus : undefined;
    const inferredStatus = explicitStatus ?? inferHttpStatusFromErrorMeta(type, code);
    if (explicitStatus || type || code || param) {
      return {
        httpStatus: inferredStatus,
        type: type || undefined,
        code: code || undefined,
        param: param || undefined,
        message: message || undefined,
      };
    }
  }
  return null;
}

export function isContextWindowExceededError(errOrMsg, codexErrorInfo = "") {
  if (errOrMsg && typeof errOrMsg === "object") {
    if (errOrMsg.contextWindowExceeded === true) return true;
    if (Number(errOrMsg.httpStatus || 0) === 413) return true;
  }
  const info = String(
    codexErrorInfo ||
      (errOrMsg && typeof errOrMsg === "object"
        ? errOrMsg.codexErrorInfo || extractCodexErrorInfo(errOrMsg.body?.error || errOrMsg.body)
        : "") ||
      "",
  )
    .toLowerCase()
    .replace(/^codex_error_info_string_/, "");
  if (
    info === "contextwindowexceeded" ||
    info === "context_window_exceeded" ||
    info === "context_length_exceeded" ||
    info === "model_context_window_exceeded" ||
    info === "modelcontextwindowexceeded" ||
    info === "input_too_long" ||
    info === "prompt_too_long" ||
    info === "payload_too_large" ||
    info === "request_too_large" ||
    info === "websocket_message_too_large"
  ) {
    return true;
  }
  const parts = [];
  if (typeof errOrMsg === "string") {
    parts.push(errOrMsg);
  } else if (errOrMsg && typeof errOrMsg === "object") {
    if (errOrMsg.message) parts.push(String(errOrMsg.message));
    if (errOrMsg.additionalDetails) parts.push(String(errOrMsg.additionalDetails));
    if (errOrMsg.body && typeof errOrMsg.body === "string") {
      parts.push(errOrMsg.body.slice(0, 1000));
    } else if (errOrMsg.body && typeof errOrMsg.body === "object") {
      if (errOrMsg.body.message) parts.push(String(errOrMsg.body.message));
      if (errOrMsg.body.additionalDetails) parts.push(String(errOrMsg.body.additionalDetails));
      if (errOrMsg.body.error?.message) parts.push(String(errOrMsg.body.error.message));
      if (errOrMsg.body.error?.additionalDetails)
        parts.push(String(errOrMsg.body.error.additionalDetails));
    }
  }
  const msg = parts.join(" ").toLowerCase();
  return (
    msg.includes("ran out of room in the model's context window") ||
    msg.includes("context_length_exceeded") ||
    msg.includes("context_window_exceeded") ||
    msg.includes("model_context_window_exceeded") ||
    msg.includes("context window exceeded") ||
    msg.includes("maximum context length") ||
    msg.includes("exceeds the context window") ||
    /exceeds[^.\n]{0,40}context\s*(window|length|limit)/i.test(msg) ||
    /context\s*(window\s*)?is\s*full/i.test(msg) ||
    msg.includes("prompt is too long") ||
    msg.includes("input is too long") ||
    msg.includes("input_too_long") ||
    msg.includes("prompt_too_long") ||
    msg.includes("too many tokens") ||
    msg.includes("payload_too_large") ||
    msg.includes("request_too_large") ||
    msg.includes("websocket_message_too_large") ||
    msg.includes("payload too large") ||
    msg.includes("message too large") ||
    msg.includes("received message larger than max")
  );
}

export class AsbRpcError extends Error {
  constructor(
    message,
    {
      code,
      httpStatus,
      body,
      signIn,
      codexErrorInfo,
      contextWindowExceeded,
      retryAfter,
      errorType,
      errorCode,
      param,
    } = {},
  ) {
    super(message);
    this.name = "AsbRpcError";
    const embedded = parseEmbeddedUpstreamError({ message, body });
    this.code = code;
    this.httpStatus = httpStatus ?? embedded?.httpStatus;
    this.body = body;
    if (signIn) this.signIn = signIn;
    if (codexErrorInfo) this.codexErrorInfo = codexErrorInfo;
    if (retryAfter) this.retryAfter = String(retryAfter);
    const resolvedType = errorType || embedded?.type;
    const resolvedCode = errorCode || embedded?.code;
    const resolvedParam = param || embedded?.param;
    if (resolvedType) this.errorType = String(resolvedType);
    if (resolvedCode) this.errorCode = String(resolvedCode);
    if (resolvedParam) this.param = String(resolvedParam);
    if (
      contextWindowExceeded ||
      isContextWindowExceededError(
        { message, httpStatus: this.httpStatus, body, codexErrorInfo },
        codexErrorInfo,
      )
    ) {
      this.contextWindowExceeded = true;
    }
  }
}

export function buildAsbHeaders(cred, accept = "application/json") {
  if (!cred?.accessToken) {
    const err = new Error("Lemon Codex is not signed in (missing ChatGPT access_token)");
    err.signIn = "expired";
    throw err;
  }
  const accountId = sanitizeUpstreamAccountId(cred.accountId);
  const isFedramp = cred.isFedramp === true;
  const headers = {
    "Content-Type": "application/json",
    Accept: accept,
    Authorization: `Bearer ${cred.accessToken}`,
    "X-OpenAI-Product-Sku": CODEX_PRODUCT_SKU,
    originator: CODEX_ORIGINATOR,
    "User-Agent": CODEX_USER_AGENT,
  };
  if (accountId) {
    headers["ChatGPT-Account-Id"] = accountId;
  }
  if (isFedramp) {
    headers["X-OpenAI-Fedramp"] = "true";
  }
  return headers;
}

function mapGrpcCodeToHttpStatus(grpcCode) {
  if (typeof grpcCode === "number") {
    if (grpcCode === 3 || grpcCode === 9 || grpcCode === 11) return 400;
    if (grpcCode === 5) return 404;
    if (grpcCode === 7) return 403;
    if (grpcCode === 8) return 429;
    if (grpcCode === 14) return 503;
    if (grpcCode === 16) return 401;
    return 502;
  }
  const s = String(grpcCode || "").toUpperCase();
  if (s === "INVALID_ARGUMENT" || s === "FAILED_PRECONDITION" || s === "OUT_OF_RANGE") return 400;
  if (s === "NOT_FOUND") return 404;
  if (s === "PERMISSION_DENIED") return 403;
  if (s === "RESOURCE_EXHAUSTED") return 429;
  if (s === "UNAVAILABLE") return 503;
  if (s === "UNAUTHENTICATED") return 401;
  return 502;
}

// 原因：Codex Cloud 在临时线程被服务端回收后，Resume / Attach 可能返回 HTTP 400 + "thread not found: <id>"，
// 而非 404/410；原实现仅匹配 404/410，导致持有完整历史的会话直接抛出不可重试 400 终止整轮。
// 原因：Codex Cloud 在旧线程过期时既可能返回 HTTP 404/410，也可能返回 HTTP 400 + "thread not found" 或 "unknown thread"；
// 此前仅匹配 "thread not found"，导致 "unknown thread" 既不淘汰缓存线程也不触发冷重建，会话连续锁死在同一死亡 threadId。
// 修复依据：在尚未提交用户消息或工具回执的只读建链阶段，将 HTTP 400 + "thread not found" / "unknown thread" 与 404/410 同等视为线程失效，
// 允许按既有单次冷重建契约创建新线程并重放完整历史。
export function isMissingThreadError(err) {
  if (!(err instanceof AsbRpcError)) return false;
  if (err.httpStatus === 404 || err.httpStatus === 410) return true;
  if (err.httpStatus === 400) {
    // unknown thread service server request id 指的是请求，不能在 Attach 当作线程已消失。
    if (pendingIdDetail(err)?.startsWith(MISSING_REQUEST_ID)) return false;
    const msg = String(err.message || "");
    const bodyMsg =
      typeof err.body === "string"
        ? err.body
        : String(err.body?.message || err.body?.detail || err.body?.error?.message || "");
    const pattern = /\b(thread\s+not\s+found|unknown\s+thread)\b/i;
    return pattern.test(msg) || pattern.test(bodyMsg);
  }
  return false;
}

function threadObservationLost() {
  return new AsbRpcError(
    "云端线程已失效，无法确认本轮执行结果。未重发消息或工具结果，请先核实执行情况再继续。",
    { httpStatus: 400, errorCode: "thread_observation_lost" },
  );
}

// 原线程恢复后可能回放历史消息。只接受明确归属原回合的单个事件，包括工具请求和结束通知。
function matchesObservedTurn(result, threadId, turnId) {
  if (result?.serverRequest && result?.notification) return false;
  const events = Object.values(result?.serverRequest ?? result?.notification ?? {});
  const params = events[0]?.params;
  if (events.length !== 1 || !params || (params.threadId && params.threadId !== threadId))
    return false;
  return (
    (params.turnId ?? params.turn?.id) === turnId && (!params.turn?.id || params.turn.id === turnId)
  );
}

// 原因：本地工具耗时较长或经历路由冷却后，Path 1 Attach 可能成功，但首个 RespondServerRequest (#7) 会收到
// HTTP 404/410 "pending server request not found"；此时本批 0 条结果已被服务端受理，原分支仅在 attaching=true 时允许冷重放。
// 修复依据：仅对 404/410 且服务端明确报告挂起请求或线程缺失的 AsbRpcError 判定为挂起回合已过期，
// 配合 !anyAnswered 与 !responsesComplete 守卫允许清理旧 pending 并执行一次完整历史冷重放。
export function isMissingPendingServerRequestError(err) {
  if (!(err instanceof AsbRpcError)) return false;
  if (err.httpStatus !== 404 && err.httpStatus !== 410) return false;
  if (pendingIdDetail(err)?.startsWith(MISSING_REQUEST_ID)) return false;
  const msg = String(err.message || "");
  const bodyMsg =
    typeof err.body === "string"
      ? err.body
      : String(err.body?.message || err.body?.detail || err.body?.error?.message || "");
  const pattern =
    /\b(pending\s+server\s+request\s+not\s+found|thread\s+not\s+found|unknown\s+thread)\b/i;
  return pattern.test(msg) || pattern.test(bodyMsg);
}

// #42 的 RPC 使用 INVALID_ARGUMENT 表示挂起请求已消失。只在回传接口核对原始错误信封，
// 不能把任意 400、包装后的文案或另一个请求的 ID 当成本次被拒绝的证据。
const MISSING_REQUEST_ID = "unknown thread service server request id";
function pendingIdDetail(error) {
  const body = error.body?.error ?? error.body;
  const message = typeof body === "string" ? body : (body?.message ?? body?.detail);
  if (typeof message !== "string") return;
  const prefix = "Client specified an invalid argument: ";
  return message.startsWith(prefix) ? message.slice(prefix.length) : message;
}

function rejectedPendingId(error, requestId) {
  if (!(error instanceof AsbRpcError) || ![400, 404, 410].includes(error.httpStatus)) return false;
  const codes =
    error.httpStatus === 400
      ? [3, "INVALID_ARGUMENT", "invalid_argument"]
      : [5, "NOT_FOUND", "not_found"];
  for (const body of error.body?.error ? [error.body, error.body.error] : [error.body]) {
    if (!body || typeof body !== "object" || Array.isArray(body)) return false;
    if (body.code != null && !codes.includes(body.code)) return false;
    if (body.requestId != null && String(body.requestId) !== requestId) return false;
  }
  const detail = pendingIdDetail(error);
  return detail === MISSING_REQUEST_ID || detail === `${MISSING_REQUEST_ID}: ${requestId}`;
}

// 原因：日志显示只读建链（Attach 握手、Resume、Prewarm、模型目录与额度查询）在代理/边缘侧偶发纯传输断流
// （如 io: unexpected end of file / TLS close_notify 缺失），直接上抛 502 会触发 CLI 整包重传与退避。
// 修复依据：仅对未取消、非 AsbRpcError、非代理配置错误且无推理计费副作用的只读操作允许原地重试一次。
function isTransientTransportError(err, signal) {
  if (!err || signal?.aborted) return false;
  if (err instanceof AsbRpcError) return false;
  if (err.name === "AbortError" || err.signIn) return false;
  const msg = String(err.message || err);
  if (/^E_PROXY:|invalid tool acknowledgement|unexpected redirect/i.test(msg)) return false;
  return true;
}

class ToolAcknowledgementReadError extends Error {}
class InvalidToolAcknowledgementError extends Error {}

function checkNetworkConfiguration(err) {
  if (err?.message === "PRE_SEND: network configuration") {
    throw new AsbRpcError("网络配置读取失败，请检查代理和证书设置后再继续。", {
      httpStatus: 400,
      errorCode: "network_configuration_error",
    });
  }
}

function unconfirmedMessage(detail, remainingMs) {
  const seconds = Math.max(1, Math.ceil(remainingMs / 1000));
  return `${detail}，无法确认结果是否已送达。请等待 ${seconds} 秒并核实工具执行结果后再继续。`;
}

// 写回可能已经生效。首次就给出不可重发的明确类别，避免 502 触发整包重试后被通用 409 覆盖。
// 仅保留固定分类，不把网络异常原文、代理响应或工具内容挂到会话上。
export class UnconfirmedToolAcknowledgementError extends Error {
  constructor(error, ttlMs, position, count) {
    const [kind, reason] =
      error instanceof ToolAcknowledgementReadError
        ? ["read", "读取工具回执失败"]
        : error instanceof InvalidToolAcknowledgementError
          ? ["invalid", "无法识别工具回执"]
          : ["transport", "回传工具结果时连接异常"];
    const detail = count > 1 ? reason + "（本批第 " + position + "/" + count + " 项）" : reason;
    super(unconfirmedMessage(detail, ttlMs));
    this.detail = detail;
    this.errorCode = "tool_ack_unconfirmed_" + kind;
  }

  // 保护窗口属于首次未确认的回执。用户再次继续时只能提示剩余时间，不能重新计时。
  messageForRemaining(remainingMs) {
    return unconfirmedMessage(this.detail, remainingMs);
  }
}

// 原因：日志确认 4/6 次“工具确认结果不确定”由建连超时（timeout: connect）等零字节发包前失败引起，
// 远端从未收到该次工具回传，将其误标为 unconfirmed 会引发 409 冲突并锁死当前会话 30 秒。
// 修复依据：仅对原生传输层明确标注的 PRE_SEND: 或确定性发包前建连/DNS 失败放行，
// 发包后断流、收包超时或无法解析的 200 响应仍严格进入 unconfirmed 防重发保护。
export function isPreSendTransportError(err, { transientOnly = false } = {}) {
  if (!err || err instanceof AsbRpcError || err instanceof ToolAcknowledgementReadError)
    return false;
  if (err.name === "AbortError" || err.signIn) return false;
  const causeCode = String(err.cause?.code || "").trim();
  if (
    /^(?:connect|getaddrinfo)$/i.test(err.cause?.syscall) &&
    /^(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH)$/i.test(causeCode)
  ) {
    return true;
  }
  const raw = String(err.message || err).trim();
  const msg = raw.replace(/^PRE_SEND:\s*/i, "");
  // 原生标记也包含代理配置错误。可证明未写出，不代表值得立即重连。
  if (msg !== raw && !transientOnly) return true;
  return (
    /^timeout:\s*(?:connect|resolve)\b/i.test(msg) ||
    // 写出后发生的读异常也可能包含连接错误码，旧传输仅识别明确的建连、解析阶段。
    /^(?:connect|getaddrinfo) (?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH)\b/i.test(
      msg,
    ) ||
    /^(?:host not found|connection failed)$/i.test(msg)
  );
}

export async function callAsbUnary(
  method,
  request,
  cred,
  { fetchImpl = fetch, signal, grpcUrl = ASB_GRPC_URL, retryTransientTransport = false } = {},
) {
  const maxAttempts = retryTransientTransport ? 2 : 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let res;
    let rawText;
    try {
      res = await fetchImpl(grpcUrl, {
        method: "POST",
        headers: buildAsbHeaders(cred, "application/json"),
        body: JSON.stringify({ method, request: request ?? {} }),
        signal,
        redirect: "error",
      });
      rawText = await res.text();
    } catch (err) {
      // 已收到响应头，读体错误即使带有建连错误码也不能证明未发送；保留未知回执保护。
      if (res && method === RPC_METHODS.RESPOND_SERVER_REQUEST && err?.name !== "AbortError") {
        throw new ToolAcknowledgementReadError("Failed to read tool acknowledgement", {
          cause: err,
        });
      }
      if (!res) checkNetworkConfiguration(err);
      if (attempt + 1 < maxAttempts && isTransientTransportError(err, signal)) {
        continue;
      }
      throw err;
    }

    let parsed = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : {};
    } catch {
      parsed = null;
    }

    const toolAck = method === RPC_METHODS.RESPOND_SERVER_REQUEST;
    if (!res.ok) {
      // 空 5xx 或网关错误页不能证明服务端拒绝了写入。只有结构化拒绝才保留原有的未确认项续传语义。
      if (
        toolAck &&
        res.status >= 500 &&
        ![parsed?.message, parsed?.detail, parsed?.error?.message].some(
          (value) => typeof value === "string" && value.trim(),
        )
      ) {
        throw new InvalidToolAcknowledgementError("Invalid tool acknowledgement");
      }
      const msg =
        parsed?.message ||
        parsed?.detail ||
        parsed?.error?.message ||
        rawText.slice(0, 300) ||
        `HTTP ${res.status}`;
      const signIn = res.status === 401 ? "expired" : undefined;
      const retryAfter = res.headers?.get?.("retry-after") || "";
      const codexErrorInfo = extractCodexErrorInfo(parsed?.error || parsed);
      throw new AsbRpcError(`ASB ${method} failed (HTTP ${res.status}): ${msg}`, {
        code: parsed?.code,
        httpStatus: res.status,
        body: parsed ?? rawText,
        signIn,
        codexErrorInfo,
        retryAfter,
      });
    }

    if (
      parsed &&
      typeof parsed === "object" &&
      "code" in parsed &&
      parsed.code !== 0 &&
      parsed.code !== "OK" &&
      parsed.code !== null &&
      parsed.code !== undefined &&
      "message" in parsed &&
      !("thread" in parsed) &&
      !("data" in parsed)
    ) {
      const mappedStatus = mapGrpcCodeToHttpStatus(parsed.code);
      const signIn = mappedStatus === 401 ? "expired" : undefined;
      const codexErrorInfo = extractCodexErrorInfo(parsed?.error || parsed);
      throw new AsbRpcError(`ASB ${method} RPC error (${parsed.code}): ${parsed.message}`, {
        code: parsed.code,
        httpStatus: mappedStatus,
        body: parsed,
        signIn,
        codexErrorInfo,
      });
    }

    // 代理也会在 HTTP 200 中返回 HTML 或错误信封。没有明确 RPC 裁决时不能记为成功并继续写下一条。
    if (
      toolAck &&
      (!parsed ||
        typeof parsed !== "object" ||
        Array.isArray(parsed) ||
        parsed.error != null ||
        parsed.success === false ||
        parsed.ok === false ||
        (parsed.code != null && parsed.code !== 0 && parsed.code !== "OK"))
    ) {
      throw new InvalidToolAcknowledgementError("Invalid tool acknowledgement");
    }
    return parsed ?? {};
  }
}

export async function listLiveModels(
  cred,
  { fetchImpl = fetch, signal, grpcUrl = ASB_GRPC_URL } = {},
) {
  const res = await callAsbUnary(RPC_METHODS.LIST_MODELS, { limit: 100 }, cred, {
    fetchImpl,
    signal,
    grpcUrl,
    retryTransientTransport: true,
  });
  const values = res?.data?.values;
  if (!Array.isArray(values)) throw new AsbRpcError("Invalid model catalog", { httpStatus: 502 });
  if (!values.length) return [];

  const defaultsById = new Map(DEFAULT_MODELS.map((m) => [m.id, m]));
  return values
    .filter((m) => m && !m.hidden && (m.id || m.model))
    .map((m) => {
      const id = String(m.id || m.model);
      const fallback = defaultsById.get(id);
      const displayName = String(m.displayName || fallback?.displayName || id);
      const efforts = Array.isArray(m.supportedReasoningEfforts?.values)
        ? [
            ...new Set(
              m.supportedReasoningEfforts.values
                .map((e) =>
                  String(typeof e === "string" ? e : e?.reasoningEffort || "")
                    .trim()
                    .toLowerCase(),
                )
                .filter((x) => VALID_EFFORTS.includes(x)),
            ),
          ]
        : fallback?.efforts || ["low", "medium", "high", "xhigh", "max"];
      const modalities = Array.isArray(m.inputModalities?.values) ? m.inputModalities.values : null;
      const image = modalities
        ? modalities.some((x) => String(x).includes("IMAGE"))
        : (fallback?.image ?? true);
      const additionalTierList = Array.isArray(m.additionalSpeedTiers?.values)
        ? m.additionalSpeedTiers.values
        : Array.isArray(m.additionalSpeedTiers)
          ? m.additionalSpeedTiers
          : [];
      const serviceTierList = Array.isArray(m.serviceTiers?.values)
        ? m.serviceTiers.values
        : Array.isArray(m.serviceTiers)
          ? m.serviceTiers
          : [];
      const rawTiers = [
        ...additionalTierList.map((t) => (typeof t === "string" ? t : t?.id)),
        ...serviceTierList.map((t) => (typeof t === "string" ? t : t?.id)),
      ];
      const serviceTiers = [
        ...new Set(rawTiers.map((t) => normalizeServiceTier(t, null)).filter(Boolean)),
      ];
      const familyMatch = id.match(/^gpt-([0-9]+(?:\.[0-9]+)?)/i);
      const liveContext = Number(m.contextWindow || m.context_window || m.maxContextTokens || 0);
      const liveOutput = Number(m.maxOutputTokens || m.max_output_tokens || 0);
      return {
        id,
        displayName,
        name: `${DISPLAY_PREFIX}${displayName}`,
        description: String(m.description || ""),
        context: liveContext > 0 ? liveContext : fallback?.context || 272000,
        maxContext:
          Number(m.maxContextWindow || m.max_context_window || 0) ||
          (liveContext > 0 ? liveContext : fallback?.maxContext || MAX_MODEL_CONTEXT_WINDOW),
        output: liveOutput > 0 ? liveOutput : fallback?.output || 128000,
        efforts,
        defaultEffort: normalizeEffort(
          m.defaultReasoningEffort,
          fallback?.defaultEffort || "medium",
        ),
        serviceTiers:
          m.serviceTiers !== undefined || m.additionalSpeedTiers !== undefined
            ? serviceTiers
            : fallback?.serviceTiers || [],
        family: fallback?.family || (familyMatch ? familyMatch[1] : "other"),
        latest: fallback?.latest ?? false,
        image,
      };
    });
}

export async function readAccountRateLimits(
  cred,
  { fetchImpl = fetch, signal, grpcUrl = ASB_GRPC_URL } = {},
) {
  const res = await callAsbUnary(RPC_METHODS.READ_RATE_LIMITS, {}, cred, {
    fetchImpl,
    signal,
    grpcUrl,
    retryTransientTransport: true,
  });
  const rl = res?.rateLimits || res?.rateLimitsByLimitId?.values?.codex || null;
  if (!rl) return null;
  return rl;
}

export function extractServerRequestId(idObj) {
  if (typeof idObj === "string") return idObj;
  if (idObj && typeof idObj === "object") {
    if (typeof idObj.string === "string" && idObj.string) return idObj.string;
    if (idObj.integer !== undefined && idObj.integer !== null) return String(idObj.integer);
  }
  return "";
}

export function sanitizeToolCallId(raw) {
  const s = String(raw || "").trim();
  if (!s) return `call_${crypto.randomBytes(12).toString("hex")}`;
  const cleaned = s.replace(/[^a-zA-Z0-9_-]/g, "_");
  return cleaned.slice(0, 128) || `call_${crypto.randomBytes(12).toString("hex")}`;
}

export function truncateTextHeadTail(text, maxChars) {
  const s = typeof text === "string" ? text : String(text ?? "");
  const cap = Number(maxChars || 0);
  if (!cap || cap <= 0 || s.length <= cap) return s;
  const markerTpl = (omitted) => `\n...[truncated ${omitted} chars of ${s.length} total]...\n`;
  const estMarkerLen = markerTpl(s.length).length;
  if (cap <= estMarkerLen + 32) {
    return s.slice(0, cap);
  }
  const budget = cap - estMarkerLen;
  const headLen = Math.floor(budget * 0.6);
  const tailLen = Math.max(0, budget - headLen);
  const omitted = s.length - headLen - tailLen;
  return `${s.slice(0, headLen)}${markerTpl(omitted)}${tailLen > 0 ? s.slice(s.length - tailLen) : ""}`;
}

export function normalizeToolOutputItems(content, { maxChars = MAX_TOOL_OUTPUT_CHARS } = {}) {
  const items = [];
  if (typeof content === "string") {
    items.push({ inputText: { text: truncateTextHeadTail(content, maxChars) } });
    return items;
  }
  if (Array.isArray(content)) {
    const texts = [];
    for (const part of content) {
      if (!part) continue;
      if (typeof part === "string") {
        texts.push(part);
      } else if (
        typeof part.text === "string" &&
        (!part.type ||
          part.type === "text" ||
          part.type === "input_text" ||
          part.type === "output_text")
      ) {
        texts.push(part.text);
      } else if (part.type === "image_url") {
        const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
        if (url) items.push({ inputImage: { imageUrl: url } });
      } else if (part.type === "input_image" && part.image_url) {
        const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
        if (url) items.push({ inputImage: { imageUrl: url } });
      } else if (part.type === "image" && part.source?.type === "base64" && part.source?.data) {
        const mt = part.source.media_type || "image/png";
        items.push({ inputImage: { imageUrl: `data:${mt};base64,${part.source.data}` } });
      } else {
        texts.push(JSON.stringify(part));
      }
    }
    if (texts.length > 0) {
      items.unshift({ inputText: { text: truncateTextHeadTail(texts.join("\n"), maxChars) } });
    }
  } else if (content && typeof content === "object") {
    if (content.type === "image_url") {
      const url =
        typeof content.image_url === "string" ? content.image_url : content.image_url?.url;
      if (url) items.push({ inputImage: { imageUrl: url } });
    } else if (content.type === "input_image" && content.image_url) {
      const url =
        typeof content.image_url === "string" ? content.image_url : content.image_url?.url;
      if (url) items.push({ inputImage: { imageUrl: url } });
    } else if (
      content.type === "image" &&
      content.source?.type === "base64" &&
      content.source?.data
    ) {
      const mt = content.source.media_type || "image/png";
      items.push({ inputImage: { imageUrl: `data:${mt};base64,${content.source.data}` } });
    } else {
      items.push({ inputText: { text: truncateTextHeadTail(JSON.stringify(content), maxChars) } });
    }
  } else if (content !== null && content !== undefined) {
    items.push({ inputText: { text: truncateTextHeadTail(JSON.stringify(content), maxChars) } });
  }
  if (items.length === 0) {
    items.push({ inputText: { text: "" } });
  }
  return items;
}

export async function respondDynamicToolCall(
  cred,
  {
    threadId,
    requestId,
    content,
    success = true,
    fetchImpl = fetch,
    signal,
    grpcUrl = ASB_GRPC_URL,
  },
) {
  return callAsbUnary(
    RPC_METHODS.RESPOND_SERVER_REQUEST,
    {
      threadId,
      requestId: String(requestId),
      result: {
        dynamicToolCallResponse: {
          contentItems: { values: normalizeToolOutputItems(content) },
          success: Boolean(success),
        },
      },
    },
    cred,
    { fetchImpl, signal, grpcUrl },
  );
}

async function respondPendingToolCall(cred, options, pending) {
  try {
    return await respondDynamicToolCall(cred, options);
  } catch (error) {
    // 首项建连失败也会中断整个批次。仅在当前项明确未写出时共享一次重连，
    // 第二次若送达不明，仍交给原防重逻辑。
    if (
      pending.reconnected ||
      options.signal.aborted ||
      !isPreSendTransportError(error, { transientOnly: true })
    )
      throw error;
    pending.reconnected = true;
    return respondDynamicToolCall(cred, options);
  }
}

export async function rejectServerRequest(
  cred,
  {
    threadId,
    requestId,
    message = "Unsupported server request in stateless proxy",
    code = -32601,
    fetchImpl = fetch,
    signal,
    grpcUrl = ASB_GRPC_URL,
  },
) {
  if (!threadId || !requestId) return;
  try {
    await callAsbUnary(
      RPC_METHODS.RESPOND_SERVER_REQUEST,
      {
        threadId,
        requestId: String(requestId),
        error: { code, message },
      },
      cred,
      { fetchImpl, signal, grpcUrl },
    );
  } catch {
    // Best-effort rejection to avoid turn deadlock.
  }
}

export async function prewarmAeonChild(
  cred,
  {
    model = "gpt-6.2-sol",
    serviceTier,
    modelContextWindow = null,
    developerInstructions,
    baseInstructions,
    dynamicTools,
    disableApps = true,
    ephemeral = true,
    threadSource = "aeon_child",
    serviceName = "",
    fetchImpl = fetch,
    signal,
    grpcUrl = ASB_GRPC_URL,
  } = {},
) {
  const tier = normalizeServiceTier(serviceTier, null);
  const ctxWindow = normalizeModelContextWindow(modelContextWindow, null);
  const service = String(serviceName || "").trim();
  // An aeon service thread (Dot/Orbit, Codex Work) rides the "aeon" source; the legacy
  // stateless child path keeps "aeon_child". serviceName is an ASB thread field, not a header.
  const resolvedThreadSource = service ? "aeon" : String(threadSource || "").trim() || "aeon_child";
  const req = {
    ephemeral,
    threadSource: resolvedThreadSource,
    model,
    deferredEnvironment: true,
    enableTokenUsageProjection: true,
  };
  if (service) req.serviceName = service;
  if (tier) req.serviceTier = { string: tier };
  const cfg = {};
  if (disableApps) {
    cfg.features = { flags: { apps: false } };
  }
  if (ctxWindow) {
    cfg.model_context_window = Math.min(ctxWindow, getMaxModelContextWindow(model));
  }
  if (Object.keys(cfg).length > 0) {
    req.config = cfg;
  }
  if (Array.isArray(dynamicTools) && dynamicTools.length > 0) {
    req.dynamicTools = { values: dynamicTools };
  }
  if (developerInstructions) req.developerInstructions = String(developerInstructions);
  if (baseInstructions) req.baseInstructions = String(baseInstructions);

  const res = await callAsbUnary(RPC_METHODS.PREWARM, req, cred, {
    fetchImpl,
    signal,
    grpcUrl,
    retryTransientTransport: true,
  });
  const threadId = res?.thread?.id;
  if (!threadId) {
    throw new AsbRpcError("ASB ThreadService/Prewarm returned no thread.id", { body: res });
  }
  let appliedServiceTier = tier;
  if (res?.serviceTier && typeof res.serviceTier === "object") {
    if (typeof res.serviceTier.string === "string" && res.serviceTier.string.trim()) {
      appliedServiceTier = normalizeServiceTier(res.serviceTier.string, null);
    } else if ("null" in res.serviceTier) {
      appliedServiceTier = null;
    }
  }
  return { threadId, thread: res.thread, appliedServiceTier, raw: res };
}

export async function resumeThread(
  cred,
  threadId,
  { wait = true, sharedAccess = false, fetchImpl = fetch, signal, grpcUrl = ASB_GRPC_URL } = {},
) {
  return callAsbUnary(RPC_METHODS.RESUME, { threadId, wait, sharedAccess }, cred, {
    fetchImpl,
    signal,
    grpcUrl,
    retryTransientTransport: true,
  });
}

export async function interruptTurn(
  cred,
  threadId,
  turnId,
  { fetchImpl = fetch, grpcUrl = ASB_GRPC_URL } = {},
) {
  if (!threadId || !turnId) return;
  try {
    await callAsbUnary(RPC_METHODS.INTERRUPT_TURN, { threadId, turnId }, cred, {
      fetchImpl,
      grpcUrl,
    });
  } catch {
    // Best-effort cancellation cleanup.
  }
}

/**
 * Parses an application/x-ndjson ReadableStream from ThreadService/Attach
 * into decoded ASB stream envelope objects.
 */
export async function* iterNdjsonEnvelopes(
  body,
  { maxLineBytes = 32 * 1024 * 1024, maxBytes = Infinity, signal } = {},
) {
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buf = "";
  const onAbort = () => {
    reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  }
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (value) {
        maxBytes -= value.byteLength;
        if (maxBytes < 0) throw new Error("Attach observation exceeded byte budget");
        buf += decoder.decode(value, { stream: !done });
      } else if (done) {
        buf += decoder.decode();
      }

      let nl;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const rawLine = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (rawLine.length > maxLineBytes) {
          throw new Error(`ASB NDJSON line exceeded ${maxLineBytes} bytes`);
        }
        const line = rawLine.trim();
        if (!line) continue;
        yield JSON.parse(line);
      }

      if (buf.length > maxLineBytes) {
        throw new Error(`ASB NDJSON line exceeded ${maxLineBytes} bytes`);
      }

      if (done) {
        const tail = buf.trim();
        if (tail) yield JSON.parse(tail);
        return;
      }
    }
  } finally {
    if (signal) signal.removeEventListener("abort", onAbort);
    try {
      reader.releaseLock();
    } catch {}
  }
}

// Attach 会先回放线程用量和进度。它们不证明回执送达，也不能挡住后续终稿。
// 只跳过已知的只读事件，避免把携带相同回合 ID 的新工具、混合事件或错误当成进度。
function classifyToolObservation(env, threadId, turnId, hasAnswer) {
  const result = env?.result;
  const note = result?.notification;
  if (env?.error || result?.error || result?.serverRequest || !note) return;
  const events = Object.entries(note);
  if (events.length !== 1) return;
  const [kind, event] = events[0];
  const p = event?.params;
  if (!p || event.error || p.error || p.turn?.error) return;
  if (p.turnId !== undefined && p.turnId !== turnId) return;
  if (p.turn !== undefined && p.turn?.id !== turnId) return;
  if (kind === "turnCompleted") {
    if (hasAnswer && p.threadId === threadId && p.turn?.status === "TURN_STATUS_COMPLETED")
      return "complete";
    return;
  }
  if (p.turn?.status !== undefined && p.turn.status !== "TURN_STATUS_IN_PROGRESS") return;
  // 旧版只带 turnId 的文字增量只能丢弃，绝不用于补全终稿的归属。
  if (kind === "itemAgentMessageDelta" || kind === "itemReasoningSummaryTextDelta") {
    if (p.threadId !== undefined && p.threadId !== threadId) return;
    if (!hasAnswer && p.turnId === turnId && typeof p.delta === "string") return "skip";
    return;
  }
  if (p.threadId !== threadId) return;
  if (kind === "threadTokenUsageUpdated") {
    // 用量快照允许省略 turnId，仅消耗本次读取预算，不进入计费或消息投影。
    const usage = p.tokenUsage;
    if (usage && typeof usage === "object" && !Array.isArray(usage) && !usage.error) return "skip";
    return;
  }
  if (hasAnswer) return;
  if (kind === "turnStarted" && p.turn?.id === turnId) return "skip";
  if (p.turnId !== turnId) return;
  if (kind === "itemReasoningSummaryPartAdded") return "skip";
  if (kind !== "itemStarted" && kind !== "itemCompleted") return;
  const item = p.item;
  if (!item || Object.keys(item).length !== 1) return;
  const message = item.agentMessage;
  const content = message ?? item.reasoning;
  if (!content || content.error || typeof content.id !== "string" || !content.id.trim()) return;
  if (kind === "itemStarted" || item.reasoning) return "skip";
  if (typeof message.text !== "string" || !message.text.trim()) return;
  if (["commentary", "AGENT_MESSAGE_PHASE_COMMENTARY"].includes(message.phase)) return "skip";
  if (["final_answer", "AGENT_MESSAGE_PHASE_FINAL_ANSWER"].includes(message.phase)) return "answer";
}

// 回执丢失时，原 Attach 可能已有完整的回合终稿。核实期间不发送 RPC、不向外输出增量，
// 不把工具请求、历史回放或超时当作确认。只将可核实的两个事件交还给同一个事件处理器。
async function observeCompletedToolTurn(body, ctl, pending, budgetMs, reopen) {
  const { threadId, turnId } = pending;
  if (!turnId || !threadId || budgetMs <= 0 || ctl.signal.aborted) return;
  const timer = setTimeout(() => ctl.abort(), budgetMs);
  let answer;
  let count = 0;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      for await (const env of iterNdjsonEnvelopes(body, {
        signal: ctl.signal,
        maxBytes: 1024 * 1024,
      })) {
        if (ctl.signal.aborted || ++count > 256) return;
        const kind = classifyToolObservation(env, threadId, turnId, Boolean(answer));
        if (kind === "skip") continue;
        if (kind === "complete") return [answer, env];
        if (kind !== "answer") return;
        answer = env;
      }
      // 原观察流可在回执丢失时一同结束；只对完全空的流重连，不能拼接不完整证据。
      if (count || attempt || ctl.signal.aborted) return;
      body = (await reopen()).body;
    }
  } catch {
    // 旁路读取失败不能覆盖首次写入的不确定状态，外层优先处理用户取消。
    return;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Manages clean prewarmed standby aeon_child threads + stateful responseId -> threadId chains.
 * Standby threads are unused (0 turns), guaranteeing zero cross-conversation leakage.
 */
export class AeonChildSessionManager {
  constructor({
    maxStandby = 2,
    standbyTtlMs = 4 * 60 * 1000,
    maxChains = 200,
    pendingTtlMs = 10 * 60 * 1000,
    unconfirmedPendingTtlMs = 30 * 1000,
    convTtlMs = 15 * 60 * 1000,
    maxConvThreads = 100,
  } = {}) {
    this.maxStandby = maxStandby;
    this.standbyTtlMs = standbyTtlMs;
    this.maxChains = maxChains;
    this.pendingTtlMs = pendingTtlMs;
    this.unconfirmedPendingTtlMs = unconfirmedPendingTtlMs;
    this.convTtlMs = convTtlMs;
    this.maxConvThreads = maxConvThreads;
    this.standby = [];
    this.chains = new Map(); // responseId -> { threadId, model, principalKey, updatedAt }
    this.replenishing = new Set();
    this.pendingTurns = new Map(); // threadId -> PendingTurn
    this.pendingByCallId = new Map(); // `${principalKey}\0${clientCallId}` -> PendingTurn
    this.convThreads = new Map(); // `${principalKey}\0${prefixHash}` -> { threadId, accountId, principalKey, model, appliedServiceTier, lastUsage, updatedAt, inFlight }
    this.observedContextWindows = new Map(); // lower(modelId) -> live modelContextWindow observed from threadTokenUsageUpdated
    this._epoch = 0;
  }

  _key(cred, model, devInstructions = "", serviceTier = "", modelContextWindow = null) {
    const h = crypto
      .createHash("sha256")
      .update(
        `${credPrincipalKey(cred)}\0${model}\0${serviceTier || ""}\0${modelContextWindow || ""}\0${devInstructions || ""}`,
      )
      .digest("hex")
      .slice(0, 16);
    return h;
  }

  _convKey(principalKey, prefixHash) {
    return `${principalKey || ""}\0${prefixHash}`;
  }

  _pendingCallKey(principalKey, callId) {
    return `${principalKey || ""}\0${callId}`;
  }

  recordModelContextWindow(model, windowTokens) {
    const m = String(model || "")
      .trim()
      .toLowerCase();
    const n = Number(windowTokens || 0);
    if (!m || !Number.isFinite(n) || n <= 0) return;
    this.observedContextWindows.set(m, Math.floor(n));
  }

  getObservedContextWindow(model) {
    const m = String(model || "")
      .trim()
      .toLowerCase();
    if (!m) return 0;
    return this.observedContextWindows.get(m) || 0;
  }

  clear() {
    this._epoch++;
    this.standby = [];
    this.replenishing.clear();
    this.chains.clear();
    this.pendingTurns.clear();
    this.pendingByCallId.clear();
    this.convThreads.clear();
    this.observedContextWindows.clear();
  }

  // 原因：工具回传断网后进入 unconfirmed 未知状态且永远不可再恢复，若沿用 10 分钟 pendingTtlMs 会把同一会话锁死 10 分钟
  // 并阻塞驱动空闲回收。修复依据：对 unconfirmed 使用独立的短保护窗口（默认 30s），拦截紧随其后的自动重试与并发重复后自动释放。
  pendingDeadline(pending) {
    return pending.unconfirmed
      ? (pending.unconfirmedAt || pending.updatedAt) + this.unconfirmedPendingTtlMs
      : pending.updatedAt + this.pendingTtlMs;
  }

  _prune() {
    const now = Date.now();
    this.standby = this.standby.filter((x) => now - x.createdAt < this.standbyTtlMs);
    if (this.chains.size > this.maxChains) {
      const oldest = [...this.chains.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt);
      for (const [k] of oldest.slice(0, this.chains.size - this.maxChains)) {
        this.chains.delete(k);
      }
    }
    for (const [tid, pending] of this.pendingTurns.entries()) {
      if (!pending.inFlight && now >= this.pendingDeadline(pending)) {
        this.clearPendingTurn(tid);
      }
    }
    for (const [hash, entry] of this.convThreads.entries()) {
      if (!entry.inFlight && now - entry.updatedAt > this.convTtlMs) {
        this.convThreads.delete(hash);
      }
    }
    if (this.convThreads.size > this.maxConvThreads) {
      const oldest = [...this.convThreads.entries()]
        .filter(([, v]) => !v.inFlight)
        .sort((a, b) => a[1].updatedAt - b[1].updatedAt);
      for (const [k] of oldest.slice(0, Math.max(0, this.convThreads.size - this.maxConvThreads))) {
        this.convThreads.delete(k);
      }
    }
  }

  getChain(responseId, cred = null) {
    if (!responseId) return null;
    const entry = this.chains.get(String(responseId)) || null;
    if (!entry) return null;
    if (cred && entry.principalKey && entry.principalKey !== credPrincipalKey(cred)) {
      return null;
    }
    return entry;
  }

  saveChain(responseId, threadId, model, cred = null, meta = {}) {
    if (!responseId || !threadId) return;
    this.chains.set(String(responseId), {
      threadId,
      model,
      requestedModel: meta?.requestedModel || model,
      principalKey: cred ? credPrincipalKey(cred) : "",
      lastDevHash: meta?.devHash ? String(meta.devHash) : "",
      lastUsage: meta?.usage || null,
      updatedAt: Date.now(),
    });
    this._prune();
  }

  deleteChain(responseId) {
    if (!responseId) return;
    this.chains.delete(String(responseId));
  }

  registerPendingToolCalls({
    cred,
    threadId,
    turnId,
    model,
    requestedModel,
    appliedServiceTier,
    calls,
    answeredRequestIds,
    answeredCallIds,
    toolMetaMap,
    lastUsage,
  }) {
    if (!threadId || !Array.isArray(calls) || calls.length === 0) return null;
    const existing = this.pendingTurns.get(threadId);
    const pending = existing || {
      threadId,
      turnId: turnId || "",
      model: model || "",
      requestedModel: requestedModel || model,
      appliedServiceTier: appliedServiceTier ?? null,
      credAccountId: sanitizeUpstreamAccountId(cred?.accountId),
      principalKey: cred ? credPrincipalKey(cred) : "",
      calls: new Map(),
      answeredRequestIds: new Set(),
      // 新线程也可能再次挂起，已执行调用的防重范围必须跨后续各批保留。
      answeredCallIds: new Set(answeredCallIds),
      toolMetaMap: toolMetaMap || null,
      lastUsage: lastUsage || null,
      inFlight: false,
      updatedAt: Date.now(),
    };
    pending.turnId = turnId || pending.turnId;
    pending.model = model || pending.model;
    // 同一云端回合可能连续多轮调用工具。上一批仅保留已答请求和调用 ID，用于过滤重放事件。
    for (const cid of pending.calls.keys()) {
      const key = this._pendingCallKey(pending.principalKey, cid);
      if (this.pendingByCallId.get(key) === pending) this.pendingByCallId.delete(key);
    }
    pending.calls.clear();
    pending.reconnected = false;
    pending.appliedServiceTier = appliedServiceTier ?? pending.appliedServiceTier;
    if (cred) pending.principalKey = credPrincipalKey(cred);
    if (toolMetaMap && toolMetaMap.size > 0) pending.toolMetaMap = toolMetaMap;
    if (lastUsage && (lastUsage.inputTokens > 0 || lastUsage.outputTokens > 0)) {
      pending.lastUsage = lastUsage;
    }
    pending.inFlight = false;
    pending.updatedAt = Date.now();
    if (answeredRequestIds) {
      for (const rid of answeredRequestIds) pending.answeredRequestIds.add(rid);
    }
    for (const c of calls) {
      pending.calls.set(c.callId, {
        callId: c.callId,
        requestId: c.requestId,
        name: c.name,
        answered: false,
      });
      this.pendingByCallId.set(this._pendingCallKey(pending.principalKey, c.callId), pending);
    }
    this.pendingTurns.set(threadId, pending);
    this.pendingChanged?.();
    this._prune();
    return pending;
  }

  matchPendingToolResults(cred, toolResults) {
    this._prune();
    if (!Array.isArray(toolResults) || toolResults.length === 0) return null;
    const reqPrincipal = credPrincipalKey(cred);
    for (let i = toolResults.length - 1; i >= 0; i--) {
      const cid = String(toolResults[i]?.callId || "");
      if (!cid) continue;
      const pending = this.pendingByCallId.get(this._pendingCallKey(reqPrincipal, cid));
      if (!pending) continue;
      if (pending.principalKey && pending.principalKey !== reqPrincipal) continue;
      // 正在回传或部分确认仍然有归属，不能被当成无租约的完整历史另发推理。
      if (pending.calls.has(cid)) return pending;
    }
    return null;
  }

  claimQueuedInput(pending, parsed, allowDetached) {
    const cancelled = pending.cancelledReply;
    if (
      !cancelled ||
      !pending.unconfirmed ||
      pending.inFlight ||
      pending.requestedModel !== parsed.model ||
      parsed.previousResponseId ||
      !parsed.canReplayFullHistory ||
      allowDetached !== true
    )
      return;
    const current = parsed.replySource?.();
    if (
      !current ||
      current.turnKey === cancelled.turnKey ||
      current.batchHash !== cancelled.batchHash ||
      ![...current.users].some((user) => !cancelled.users.has(user))
    )
      return;

    // 新输入只可认领一次。旧批次保留原 409 和到期时间，新线程只收到历史上下文。
    pending.cancelledReply = undefined;
    return {
      threadId: pending.threadId,
      callIds: new Set([...pending.answeredCallIds, ...pending.calls.keys()]),
    };
  }

  acceptsToolResults(pending, toolResults) {
    if (pending.inFlight || pending.unconfirmed) return false;
    const received = new Set();
    for (const result of toolResults) {
      const entry = pending.calls.get(result.callId);
      if (!entry || received.has(result.callId)) return false;
      received.add(result.callId);
      if (entry.answered && entry.resultHash !== toolResultHash(result)) return false;
    }
    const remaining = [...pending.calls.values()].filter((entry) => !entry.answered);
    return remaining.length > 0 && remaining.every((entry) => received.has(entry.callId));
  }

  clearPendingTurn(threadId) {
    const pending = this.pendingTurns.get(threadId);
    if (!pending) return;
    for (const cid of pending.calls.keys()) {
      const key = this._pendingCallKey(pending.principalKey, cid);
      if (this.pendingByCallId.get(key) === pending) {
        this.pendingByCallId.delete(key);
      }
    }
    this.pendingTurns.delete(threadId);
    this.pendingChanged?.();
  }

  checkoutConversationThread(cred, prefixHash) {
    this._prune();
    if (!prefixHash) return null;
    const reqPrincipal = credPrincipalKey(cred);
    const entry = this.convThreads.get(this._convKey(reqPrincipal, prefixHash));
    if (!entry || entry.inFlight) return null;
    if (entry.principalKey && entry.principalKey !== reqPrincipal) return null;
    entry.inFlight = true;
    entry.updatedAt = Date.now();
    return entry;
  }

  saveConversationThread(
    prefixHash,
    { threadId, accountId, principalKey, cred, model, appliedServiceTier, lastUsage = null },
  ) {
    if (!prefixHash || !threadId) return;
    const cleanAcct = sanitizeUpstreamAccountId(accountId);
    const pk =
      principalKey || (cred ? credPrincipalKey(cred) : cleanAcct ? `a:${cleanAcct}\0` : "");
    this.convThreads.set(this._convKey(pk, prefixHash), {
      threadId,
      accountId: cleanAcct,
      principalKey: pk,
      model: model || "",
      appliedServiceTier: appliedServiceTier ?? null,
      lastUsage: lastUsage || null,
      updatedAt: Date.now(),
      inFlight: false,
    });
    this._prune();
  }

  releaseConversationThread(
    prefixHash,
    { drop = false, cred = null, principalKey = "", threadId = "" } = {},
  ) {
    if (!prefixHash) return;
    const pk = principalKey || (cred ? credPrincipalKey(cred) : "");
    const mapKey = this._convKey(pk, prefixHash);
    const entry = this.convThreads.get(mapKey);
    if (!entry) return;
    if (threadId && entry.threadId !== threadId) return;
    if (drop) this.convThreads.delete(mapKey);
    else {
      entry.inFlight = false;
      entry.updatedAt = Date.now();
    }
  }

  async acquireThread(
    cred,
    {
      model,
      serviceTier,
      modelContextWindow = null,
      developerInstructions,
      baseInstructions,
      dynamicTools,
      threadSource = "aeon_child",
      serviceName = "",
      warmPool = true,
      previousResponseId,
      fetchImpl = fetch,
      signal,
      grpcUrl = ASB_GRPC_URL,
    },
  ) {
    this._prune();
    const tier = normalizeServiceTier(serviceTier, null);
    const ctxWindow = normalizeModelContextWindow(modelContextWindow, null);
    const hasTools = Array.isArray(dynamicTools) && dynamicTools.length > 0;
    if (previousResponseId) {
      const existing = this.getChain(previousResponseId, cred);
      if (!existing || existing.requestedModel !== model) {
        throw new AsbRpcError("Previous response expired or belongs to another session", {
          httpStatus: 409,
        });
      }
      return {
        threadId: existing.threadId,
        reused: true,
        chained: true,
        appliedServiceTier: tier,
        lastDevHash: existing.lastDevHash || "",
        lastUsage: existing.lastUsage || null,
      };
    }

    // Standby threads are Codex child threads only; a service-routed thread (Dot/Orbit,
    // Codex Work) must never be handed to an aeon_child request or vice versa.
    const canStandby =
      warmPool && !baseInstructions && !hasTools && !serviceName && threadSource === "aeon_child";
    const key = this._key(cred, model, developerInstructions, tier || "", ctxWindow);
    if (canStandby) {
      const idx = this.standby.findIndex((x) => x.key === key);
      if (idx >= 0) {
        const picked = this.standby.splice(idx, 1)[0];
        this._replenishAsync(cred, {
          model,
          serviceTier: tier,
          modelContextWindow: ctxWindow,
          developerInstructions,
          fetchImpl,
          grpcUrl,
        });
        return {
          threadId: picked.threadId,
          reused: true,
          chained: false,
          appliedServiceTier: picked.appliedServiceTier ?? tier,
        };
      }
    }

    const pre = await prewarmAeonChild(cred, {
      model,
      serviceTier: tier,
      modelContextWindow: ctxWindow,
      developerInstructions,
      baseInstructions,
      dynamicTools,
      threadSource,
      serviceName,
      fetchImpl,
      signal,
      grpcUrl,
    });

    if (canStandby) {
      this._replenishAsync(cred, {
        model,
        serviceTier: tier,
        modelContextWindow: ctxWindow,
        developerInstructions,
        fetchImpl,
        grpcUrl,
      });
    }

    return {
      threadId: pre.threadId,
      reused: false,
      chained: false,
      appliedServiceTier: pre.appliedServiceTier,
    };
  }

  _replenishAsync(
    cred,
    { model, serviceTier, modelContextWindow = null, developerInstructions, fetchImpl, grpcUrl },
  ) {
    const tier = normalizeServiceTier(serviceTier, null);
    const ctxWindow = normalizeModelContextWindow(modelContextWindow, null);
    const key = this._key(cred, model, developerInstructions, tier || "", ctxWindow);
    const principalKey = credPrincipalKey(cred);
    if (this.replenishing.has(key)) return;
    if (this.standby.filter((x) => x.key === key).length >= 1) return;
    if (this.standby.length >= this.maxStandby) return;

    const epoch = this._epoch;
    this.replenishing.add(key);
    prewarmAeonChild(cred, {
      model,
      serviceTier: tier,
      modelContextWindow: ctxWindow,
      developerInstructions,
      fetchImpl,
      grpcUrl,
    })
      .then((res) => {
        if (epoch !== this._epoch) return;
        this._prune();
        if (this.standby.length < this.maxStandby) {
          this.standby.push({
            key,
            principalKey,
            threadId: res.threadId,
            appliedServiceTier: res.appliedServiceTier,
            createdAt: Date.now(),
          });
        }
      })
      .catch(() => {})
      .finally(() => {
        this.replenishing.delete(key);
      });
  }
}

export const defaultSessionManager = new AeonChildSessionManager();

function toolResultHash(result) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify([Boolean(result.isError), result.content]))
    .digest("hex");
}

/**
 * Full end-to-end streaming execution on an aeon_child thread:
 *   - Tool-call continuation path: Attach -> ThreadService/RespondServerRequest (resumes parked turn)
 *   - Standard turn path: Prewarm/Resume -> ThreadService/Attach (application/x-ndjson) -> ThreadService/AddUserMessage
 * Yields normalized events (deltas, native dynamic tool calls, usage, turn_completed).
 */
export async function* executeAeonChildStream(
  cred,
  {
    model = "gpt-6.2-sol",
    effort = "medium",
    serviceTier,
    modelContextWindow = null,
    inputItems,
    latestInputItems,
    chainedInputItems,
    developerInstructions,
    developerInstructionsHash,
    baseInstructions,
    dynamicTools,
    toolMetaMap,
    toolChoiceNone = false,
    toolResults,
    replySource,
    detachedFrom,
    conversationPrefixHash,
    outputSchema,
    reasoningSummary = true,
    warmPool = true,
    previousResponseId,
    canReplayFullHistory = false,
    threadId: explicitThreadId,
    estimatedPromptTokens = 0,
    estimatedDeltaTokens = 0,
    toolCallSettleMs = 250,
    threadSource = "aeon_child",
    serviceName = "",
    sessionManager = defaultSessionManager,
    fetchImpl = fetch,
    signal,
    grpcUrl = ASB_GRPC_URL,
    onDebugEvent,
  },
) {
  if (
    (!Array.isArray(inputItems) || inputItems.length === 0) &&
    (!Array.isArray(toolResults) || toolResults.length === 0)
  ) {
    throw new Error("AddUserMessage requires at least one input item");
  }

  const startedAt = Date.now();
  const requestedServiceTier = normalizeServiceTier(serviceTier, null);
  const requestedContextWindow = normalizeModelContextWindow(modelContextWindow, null);
  const routeServiceName = String(serviceName || "").trim();
  const routeThreadSource = routeServiceName
    ? "aeon"
    : String(threadSource || "").trim() || "aeon_child";
  // Never reuse the Codex standby pool for a service-routed thread.
  const effectiveWarmPool =
    routeServiceName || routeThreadSource !== "aeon_child" ? false : warmPool;
  // Conversation threads are route-scoped: a cached aeon_child thread must never be
  // checked out by a service-routed request that is supposed to use another quota.
  const conversationKey =
    conversationPrefixHash && routeServiceName
      ? `${conversationPrefixHash}\u0000${routeServiceName}`
      : conversationPrefixHash;

  async function openAttach(tid, ctl, maxAttempts = 2) {
    let attachRes;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        attachRes = await fetchImpl(grpcUrl, {
          method: "POST",
          headers: buildAsbHeaders(cred, "application/x-ndjson"),
          body: JSON.stringify({
            method: RPC_METHODS.ATTACH,
            request: { threadId: tid },
          }),
          signal: ctl.signal,
          redirect: "error",
        });
        break;
      } catch (err) {
        checkNetworkConfiguration(err);
        if (attempt + 1 < maxAttempts && isTransientTransportError(err, ctl.signal)) {
          continue;
        }
        throw err;
      }
    }

    if (!attachRes.ok) {
      const errText = await attachRes.text().catch(() => "");
      const retryAfter = attachRes.headers?.get?.("retry-after") || "";
      let parsedErr = null;
      try {
        parsedErr = errText ? JSON.parse(errText) : null;
      } catch {
        parsedErr = null;
      }
      const errMsg =
        parsedErr?.message ||
        parsedErr?.detail ||
        parsedErr?.error?.message ||
        errText.slice(0, 300) ||
        `HTTP ${attachRes.status}`;
      const codexErrorInfo = extractCodexErrorInfo(parsedErr?.error || parsedErr);
      throw new AsbRpcError(
        `ASB ThreadService/Attach failed (HTTP ${attachRes.status}): ${errMsg}`,
        {
          code: parsedErr?.code,
          httpStatus: attachRes.status,
          body: parsedErr ?? errText,
          signIn: attachRes.status === 401 ? "expired" : undefined,
          codexErrorInfo,
          retryAfter,
        },
      );
    }

    const ct = (attachRes.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (ct !== "application/x-ndjson" || !attachRes.body) {
      throw new AsbRpcError(
        `ASB ThreadService/Attach expected application/x-ndjson, got ${ct || "empty"}`,
        {
          httpStatus: attachRes.status,
        },
      );
    }
    return attachRes;
  }

  // 长时间无输出后 Attach 可能报告线程失效。只唤醒同一线程，绝不重新提交已派发的回合。
  async function resumeObservation(threadId, confirmedTurnId, attachCtl) {
    attachCtl.signal.throwIfAborted();
    if (!confirmedTurnId) throw threadObservationLost();
    try {
      const resumed = await resumeThread(cred, threadId, {
        wait: true,
        fetchImpl,
        signal: attachCtl.signal,
        grpcUrl,
      });
      attachCtl.signal.throwIfAborted();
      if (resumed?.thread?.id && resumed.thread.id !== threadId) throw threadObservationLost();
      return await openAttach(threadId, attachCtl);
    } catch {
      attachCtl.signal.throwIfAborted();
      throw threadObservationLost();
    }
  }

  // Shared NDJSON envelope pump supporting both notifications and native dynamicToolCall serverRequests.
  async function* pumpAttachStream({
    attachRes,
    verifiedCompletion,
    attachCtl,
    threadId,
    turnIdRef,
    appliedServiceTier,
    answeredRequestIds,
    answeredCallIds,
    activeToolMetaMap,
    allowReconnectOnEmptyEof = true,
    priorUsage = null,
    isResumedToolTurn = false,
    priorModel,
  }) {
    let latestUsage = null;
    let reroutedModel = priorModel || null;
    let completed = false;
    let parkedForTools = false;
    let emittedFinalOutput = false;
    let emittedReasoning = false;
    let startedImage = false;
    let sawStepProgress = false;
    let emittedOutputChars = 0;
    const collectedToolCalls = [];
    const seenNewReqIds = new Set();
    let settleTimer = null;

    const clearSettle = () => {
      if (settleTimer) {
        clearTimeout(settleTimer);
        settleTimer = null;
      }
    };

    const schedulePark = () => {
      clearSettle();
      parkedForTools = true;
      const delay = Math.max(0, Number(toolCallSettleMs) || 0);
      if (delay === 0) {
        attachCtl.abort();
      } else {
        settleTimer = setTimeout(() => {
          settleTimer = null;
          attachCtl.abort();
        }, delay);
      }
    };

    // turnStarted 可能来自历史回放。只有进入读流前已确认的回合 ID 能用来恢复。
    const confirmedTurnId = turnIdRef.value;
    let toolTurnId;
    let currentAttachRes = attachRes;
    let reattachedOnce = false;
    let resumedObservation = false;
    let skipReplayedSummary = false;
    let observedText = "";
    try {
      while (true) {
        let readFailure;
        let missingThread = false;
        try {
          for await (const env of verifiedCompletion ??
            iterNdjsonEnvelopes(currentAttachRes.body, {
              signal: attachCtl.signal,
            })) {
            if (onDebugEvent) {
              try {
                onDebugEvent(env);
              } catch {}
            }

            if (env && typeof env === "object" && env.error) {
              const msg = env.error?.message || "ASB stream error";
              const codexErrorInfo = extractCodexErrorInfo(env.error);
              const mappedStatus = env.error?.code
                ? mapGrpcCodeToHttpStatus(env.error.code)
                : undefined;
              const streamError = new AsbRpcError(msg, {
                code: env.error?.code,
                httpStatus: mappedStatus,
                body: env.error,
                codexErrorInfo,
              });
              // HTTP 200 也可能在 NDJSON 内报告 Attach 失败，和 HTTP 错误共用恢复预算。
              if (!isMissingThreadError(streamError)) throw streamError;
              missingThread = true;
              break;
            }

            if (resumedObservation && !matchesObservedTurn(env?.result, threadId, confirmedTurnId))
              continue;
            // 没有可用于摘要增量去重的游标。重挂后只取工具和结果，避免把回放的摘要拼接两次。
            if (
              skipReplayedSummary &&
              (env.result.notification?.itemReasoningSummaryPartAdded ||
                env.result.notification?.itemReasoningSummaryTextDelta)
            )
              continue;

            // Native ServerRequest handling (dynamicTools -> itemToolCall)
            const sr = env?.result?.serverRequest;
            if (sr && typeof sr === "object") {
              if (sr.itemToolCall) {
                const tc = sr.itemToolCall;
                const reqId = extractServerRequestId(tc.id);
                if (reqId && (answeredRequestIds.has(reqId) || seenNewReqIds.has(reqId))) {
                  continue;
                }
                const p = tc.params || {};
                if (p.threadId && p.threadId !== threadId) continue;
                if (turnIdRef.value && p.turnId && p.turnId !== turnIdRef.value) continue;
                const callId = sanitizeToolCallId(p.callId || reqId);
                // 普通续接也会回放同一调用并更换请求 ID，不能再次交付已执行的工具。
                if (
                  !reqId ||
                  answeredCallIds?.has(callId) ||
                  collectedToolCalls.some((call) => call.callId === callId)
                )
                  continue;
                seenNewReqIds.add(reqId);
                if (p.turnId) {
                  toolTurnId = p.turnId;
                  turnIdRef.value = p.turnId;
                }
                const name = String(p.tool || "");
                const rawArgs = p.arguments;
                let argumentsObj = {};
                let argumentsJson = "{}";
                if (typeof rawArgs === "string") {
                  argumentsJson = rawArgs;
                  try {
                    const parsed = JSON.parse(rawArgs);
                    argumentsObj = parsed && typeof parsed === "object" ? parsed : {};
                  } catch {
                    argumentsObj = {};
                  }
                } else if (rawArgs && typeof rawArgs === "object") {
                  argumentsObj = rawArgs;
                  argumentsJson = JSON.stringify(rawArgs);
                }
                const toolCallEv = {
                  type: "tool_call",
                  index: collectedToolCalls.length,
                  callId,
                  requestId: reqId,
                  name,
                  namespace: p.namespace || "",
                  argumentsObj,
                  argumentsJson,
                  toolMetaMap: activeToolMetaMap || null,
                  threadId,
                  turnId: p.turnId || turnIdRef.value || "",
                };
                emittedFinalOutput = true;
                sawStepProgress = true;
                emittedOutputChars += name.length + argumentsJson.length + 16;
                collectedToolCalls.push(toolCallEv);
                // 重挂可能回放已结束的工具。等挂起登记成功后再交付，避免执行无法回传的调用。
                if (!resumedObservation) yield toolCallEv;
                schedulePark();
                continue;
              }

              // 观察旧回合时没有新审批权限，不能发送拒绝或其它写入。
              if (resumedObservation) throw threadObservationLost();
              // Reject unexpected non-dynamic-tool approval requests so the cloud turn never hangs.
              const otherKey = Object.keys(sr)[0];
              const otherReqId = extractServerRequestId(sr[otherKey]?.id);
              if (otherReqId && !answeredRequestIds.has(otherReqId)) {
                answeredRequestIds.add(otherReqId);
                rejectServerRequest(cred, {
                  threadId,
                  requestId: otherReqId,
                  message:
                    "Use the provided client dynamic tools instead of built-in cloud sandbox tools.",
                  fetchImpl,
                  grpcUrl,
                }).catch(() => {});
              }
              continue;
            }

            const notif = env?.result?.notification;
            if (!notif || typeof notif !== "object") continue;

            if (notif.error?.params) {
              const ep = notif.error.params;
              if (turnIdRef.value && ep.turnId && ep.turnId !== turnIdRef.value) continue;
              const rawErrMsg = ep.error?.message || ep.message || "Cloud turn error";
              const embedded = parseEmbeddedUpstreamError(rawErrMsg);
              const msg = embedded?.message || rawErrMsg;
              const codexErrorInfo = extractCodexErrorInfo(ep.error || ep);
              const contextWindowExceeded = isContextWindowExceededError(
                { message: msg, httpStatus: embedded?.httpStatus, body: ep, codexErrorInfo },
                codexErrorInfo,
              );
              yield {
                type: "error",
                message: msg,
                errorInfo: codexErrorInfo || null,
                errorHttpStatus: embedded?.httpStatus,
                errorType: embedded?.type || null,
                errorCode: embedded?.code || null,
                errorParam: embedded?.param || null,
                contextWindowExceeded,
                raw: ep,
              };
              if (!ep.willRetry) {
                throw new AsbRpcError(msg, {
                  httpStatus: embedded?.httpStatus,
                  errorType: embedded?.type,
                  errorCode: embedded?.code,
                  param: embedded?.param,
                  body: ep,
                  codexErrorInfo,
                  contextWindowExceeded,
                });
              }
              continue;
            }

            if (notif.turnStarted?.params) {
              const p = notif.turnStarted.params;
              const tid = p.turn?.id || turnIdRef.value;
              if (!turnIdRef.value && tid) turnIdRef.value = tid;
              if (turnIdRef.value && tid && tid !== turnIdRef.value) continue;
              yield { type: "turn_started", threadId, turnId: turnIdRef.value, turn: p.turn };
              continue;
            }

            if (notif.modelRerouted?.params) {
              const p = notif.modelRerouted.params;
              if (turnIdRef.value && p.turnId && p.turnId !== turnIdRef.value) continue;
              reroutedModel = p.toModel || reroutedModel;
              yield {
                type: "model_rerouted",
                fromModel: p.fromModel || model,
                toModel: p.toModel || "",
                reason: p.reason || "",
              };
              continue;
            }

            if (notif.itemReasoningSummaryPartAdded?.params) {
              const p = notif.itemReasoningSummaryPartAdded.params;
              if (turnIdRef.value && p.turnId && p.turnId !== turnIdRef.value) continue;
              yield {
                type: "reasoning_summary_part_added",
                itemId: p.itemId || "",
                summaryIndex: Number(p.summaryIndex || 0),
              };
              continue;
            }

            if (notif.itemReasoningSummaryTextDelta?.params) {
              const p = notif.itemReasoningSummaryTextDelta.params;
              if (turnIdRef.value && p.turnId && p.turnId !== turnIdRef.value) continue;
              if (typeof p.delta === "string" && p.delta.length > 0) {
                emittedReasoning = true;
                sawStepProgress = true;
                emittedOutputChars += p.delta.length;
                yield {
                  type: "reasoning_summary_delta",
                  delta: p.delta,
                  itemId: p.itemId || "",
                  summaryIndex: Number(p.summaryIndex || 0),
                };
              }
              continue;
            }

            // 仅公开 reasoning summary，私有推理片段不可合并进用户可见摘要。
            if (notif.itemAgentMessageDelta?.params) {
              const p = notif.itemAgentMessageDelta.params;
              if (turnIdRef.value && p.turnId && p.turnId !== turnIdRef.value) continue;
              if (typeof p.delta === "string" && p.delta.length > 0) {
                // 增量本身没有阶段。仅在重挂时暂存，等完整事件区分进度和终稿。
                if (resumedObservation) {
                  observedText += p.delta;
                  if (observedText.length > 32 * 1024 * 1024) throw threadObservationLost();
                  continue;
                }
                emittedFinalOutput = true;
                sawStepProgress = true;
                emittedOutputChars += p.delta.length;
                yield {
                  type: "text_delta",
                  delta: p.delta,
                  itemId: p.itemId || "",
                };
              }
              continue;
            }

            if (notif.itemStarted?.params) {
              const p = notif.itemStarted.params;
              if (turnIdRef.value && p.turnId && p.turnId !== turnIdRef.value) continue;
              if (p.item?.imageGeneration) {
                const ig = p.item.imageGeneration;
                startedImage = true;
                sawStepProgress = true;
                yield {
                  type: "image_generation_started",
                  itemId: ig.id || "",
                  status: ig.status || "in_progress",
                };
              }
              continue;
            }

            if (notif.itemCompleted?.params) {
              const p = notif.itemCompleted.params;
              if (turnIdRef.value && p.turnId && p.turnId !== turnIdRef.value) continue;
              if (p.item?.agentMessage) {
                if (resumedObservation) {
                  const { phase, text } = p.item.agentMessage;
                  if (["commentary", "AGENT_MESSAGE_PHASE_COMMENTARY"].includes(phase)) {
                    observedText = "";
                  } else if (["final_answer", "AGENT_MESSAGE_PHASE_FINAL_ANSWER"].includes(phase)) {
                    if (typeof text === "string" && text.trim()) observedText = text;
                  } else throw threadObservationLost();
                  continue;
                }
                if (p.item.agentMessage.text) {
                  emittedFinalOutput = true;
                  sawStepProgress = true;
                }
                yield {
                  type: "agent_message_completed",
                  itemId: p.item.agentMessage.id || "",
                  text: p.item.agentMessage.text || "",
                  phase: p.item.agentMessage.phase || null,
                };
              } else if (p.item?.imageGeneration) {
                const ig = p.item.imageGeneration;
                const result = typeof ig.result === "string" ? ig.result : "";
                const revisedPrompt = String(ig.revisedPrompt || ig.revised_prompt || "");
                if (result) emittedFinalOutput = true;
                sawStepProgress = true;
                yield {
                  type: "image_generation_completed",
                  itemId: ig.id || "",
                  status: ig.status || (result ? "completed" : "failed"),
                  result,
                  revisedPrompt,
                  failure: ig.failure || null,
                };
              }
              continue;
            }

            if (notif.threadTokenUsageUpdated?.params) {
              const p = notif.threadTokenUsageUpdated.params;
              if (turnIdRef.value && p.turnId && p.turnId !== turnIdRef.value) continue;
              const mcw = Number(p.tokenUsage?.modelContextWindow || 0);
              if (mcw > 0) {
                sessionManager.recordModelContextWindow(reroutedModel || model, mcw);
              }
              const last = p.tokenUsage?.last;
              if (last) {
                const candidate = {
                  inputTokens: Number(last.inputTokens || 0),
                  cachedInputTokens: Number(last.cachedInputTokens || 0),
                  cacheWriteInputTokens: Number(last.cacheWriteInputTokens || 0),
                  outputTokens: Number(last.outputTokens || 0),
                  reasoningOutputTokens: Number(last.reasoningOutputTokens || 0),
                  totalTokens:
                    Number(last.totalTokens || 0) ||
                    Number(last.inputTokens || 0) + Number(last.outputTokens || 0),
                };
                // On Path 1 Attach, ASB replays the previous step's identical threadTokenUsageUpdated
                // snapshot before new step output starts; skip the stale duplicate so clients don't get 1-step-lagged usage.
                const isStaleReplay =
                  isResumedToolTurn &&
                  !sawStepProgress &&
                  priorUsage &&
                  !priorUsage.estimated &&
                  candidate.inputTokens === priorUsage.inputTokens &&
                  candidate.outputTokens === priorUsage.outputTokens &&
                  candidate.cachedInputTokens === priorUsage.cachedInputTokens &&
                  candidate.reasoningOutputTokens === priorUsage.reasoningOutputTokens;
                if (!isStaleReplay) {
                  latestUsage = candidate;
                  yield { type: "token_usage", usage: latestUsage };
                }
              }
              continue;
            }

            if (notif.turnCompleted?.params) {
              const p = notif.turnCompleted.params;
              const tid = p.turn?.id;
              if (turnIdRef.value && tid && tid !== turnIdRef.value) continue;
              // 重挂回放也可能以中断或未结算状态结束。只有明确完成且有结果才能交付成功。
              if (resumedObservation && !p.turn?.error && p.turn?.status !== "TURN_STATUS_FAILED") {
                if (
                  p.turn?.status !== "TURN_STATUS_COMPLETED" ||
                  collectedToolCalls.length ||
                  (!emittedFinalOutput && !observedText.trim())
                )
                  throw threadObservationLost();
                if (observedText.trim())
                  yield { type: "text_delta", delta: observedText, itemId: "" };
              }
              completed = true;
              sawStepProgress = true;
              clearSettle();
              const turnErrorInfo = extractCodexErrorInfo(p.turn?.error);
              const rawTurnError =
                p.turn?.error?.message ||
                (p.turn?.status === "TURN_STATUS_FAILED"
                  ? turnErrorInfo || "Cloud turn failed"
                  : null);
              const embeddedTurnError = rawTurnError
                ? parseEmbeddedUpstreamError(rawTurnError)
                : null;
              const turnError = embeddedTurnError?.message || rawTurnError;
              const contextWindowExceeded = Boolean(
                (turnError || turnErrorInfo || p.turn?.error) &&
                isContextWindowExceededError(
                  {
                    message: turnError || "",
                    httpStatus: embeddedTurnError?.httpStatus,
                    body: p.turn?.error,
                    codexErrorInfo: turnErrorInfo,
                  },
                  turnErrorInfo,
                ),
              );
              yield {
                type: "turn_completed",
                threadId,
                turnId: tid || turnIdRef.value,
                status: p.turn?.status || "TURN_STATUS_COMPLETED",
                stopReason: collectedToolCalls.length > 0 ? "tool_calls" : "stop",
                toolCalls: collectedToolCalls,
                durationMs: Number(p.turn?.durationMs || Date.now() - startedAt),
                error: turnError,
                errorInfo: turnErrorInfo || null,
                errorHttpStatus: embeddedTurnError?.httpStatus,
                errorType: embeddedTurnError?.type || null,
                errorCode: embeddedTurnError?.code || null,
                errorParam: embeddedTurnError?.param || null,
                contextWindowExceeded,
                usage: latestUsage,
                effectiveModel: reroutedModel || model,
                serviceTier: appliedServiceTier,
              };
              break;
            }
          }
        } catch (streamErr) {
          if (streamErr instanceof AsbRpcError || attachCtl.signal.aborted) throw streamErr;
          if (resumedObservation) throw threadObservationLost();
          readFailure = streamErr;
        }

        // 工具回执或消息已经送达。空 EOF 和读取异常共用一次重挂预算，不能重新发起推理。
        // 只收到公开摘要后读超时，原回合仍可能在运行。只有派发时就知道回合 ID
        // 才能在同一线程上只读重挂，并按恢复路径严格过滤历史事件。
        // 摘要后的无终态 EOF 和流内线程缺失也只是观察中断，不代表工具回执需要重发。
        const summaryInterrupted = emittedReasoning && Boolean(confirmedTurnId);
        const canObserve =
          !completed &&
          !parkedForTools &&
          !emittedFinalOutput &&
          !startedImage &&
          (!emittedReasoning || summaryInterrupted) &&
          !attachCtl.signal.aborted &&
          allowReconnectOnEmptyEof &&
          !resumedObservation;
        if (canObserve && !reattachedOnce && !missingThread) {
          reattachedOnce = true;
          try {
            currentAttachRes = await openAttach(threadId, attachCtl);
            if (summaryInterrupted) {
              resumedObservation = true;
              skipReplayedSummary = true;
            }
            continue;
          } catch (err) {
            attachCtl.signal.throwIfAborted();
            if (!isMissingThreadError(err)) {
              if (summaryInterrupted) throw threadObservationLost();
              throw err;
            }
            missingThread = true;
          }
        }
        if (missingThread) {
          attachCtl.signal.throwIfAborted();
          if (!canObserve) throw threadObservationLost();
          currentAttachRes = await resumeObservation(threadId, confirmedTurnId, attachCtl);
          resumedObservation = true;
          skipReplayedSummary = emittedReasoning;
          continue;
        }
        if (readFailure) throw readFailure;
        break;
      }
    } catch (err) {
      // Only suppress the expected AbortError from our own tool-call settle timer, never real AsbRpcErrors or caller aborts.
      if (
        !(
          parkedForTools &&
          attachCtl.signal.aborted &&
          !signal?.aborted &&
          !(err instanceof AsbRpcError)
        )
      ) {
        throw err;
      }
    } finally {
      clearSettle();
    }

    if (parkedForTools && collectedToolCalls.length > 0 && !completed) {
      // Upstream ASB does not emit threadTokenUsageUpdated synchronously with itemToolCall.
      // When schedulePark() cuts off the stream before usage arrives, synthesize a conservative
      // non-zero estimate so client auto-compaction trackers never drop to 0.
      if (!latestUsage || (latestUsage.inputTokens === 0 && latestUsage.outputTokens === 0)) {
        const estOut = Math.max(1, Math.ceil(emittedOutputChars / 4));
        const priorIn = Number(priorUsage?.inputTokens || 0);
        const priorOut = Number(priorUsage?.outputTokens || 0);
        const deltaEst = Math.max(0, Number(estimatedDeltaTokens || 0));
        const promptEst = Math.max(0, Number(estimatedPromptTokens || 0));
        const estIn = priorIn > 0 ? Math.max(priorIn + priorOut + deltaEst, promptEst) : promptEst;
        if (estIn > 0 || estOut > 0) {
          latestUsage = {
            inputTokens: estIn,
            cachedInputTokens: 0,
            cacheWriteInputTokens: 0,
            outputTokens: estOut,
            reasoningOutputTokens: 0,
            totalTokens: estIn + estOut,
            estimated: true,
          };
          yield { type: "token_usage", usage: latestUsage };
        }
      }
      sessionManager.registerPendingToolCalls({
        cred,
        threadId,
        // turnStarted 可能是历史回放。仅记录派发响应或工具本身确认的回合。
        turnId: confirmedTurnId || toolTurnId,
        model: reroutedModel || model,
        requestedModel: model,
        appliedServiceTier,
        calls: collectedToolCalls,
        answeredRequestIds,
        answeredCallIds,
        toolMetaMap: activeToolMetaMap,
        lastUsage: latestUsage,
      });
      if (resumedObservation) yield* collectedToolCalls;
      yield {
        type: "turn_completed",
        threadId,
        turnId: turnIdRef.value,
        status: "TURN_STATUS_IN_PROGRESS",
        stopReason: "tool_calls",
        toolCalls: collectedToolCalls,
        durationMs: Date.now() - startedAt,
        error: null,
        usage: latestUsage,
        effectiveModel: reroutedModel || model,
        serviceTier: appliedServiceTier,
      };
      return { parkedForTools: true, completed: false, usage: latestUsage };
    }

    if (!completed && attachCtl.signal.aborted) {
      const abortErr = new Error("ASB ThreadService/Attach stream aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    }

    if (!completed && resumedObservation) throw threadObservationLost();
    if (!completed)
      throw new AsbRpcError("ASB ThreadService/Attach stream closed before turn completion", {
        httpStatus: 502,
      });
    return { parkedForTools: false, completed: true };
  }

  // --- Path 1: Resume parked cloud turn by delivering client tool results via RespondServerRequest ---
  const matchedPending = sessionManager.matchPendingToolResults(cred, toolResults);
  if (matchedPending) {
    if (
      matchedPending.requestedModel !== model ||
      !sessionManager.acceptsToolResults(matchedPending, toolResults)
    ) {
      throw new AsbRpcError("Tool results do not match the active turn", {
        httpStatus: 409,
        errorCode: "continuation_conflict",
      });
    }
    matchedPending.inFlight = true;
    const attachCtl = new AbortController();
    const onParentAbort = () => attachCtl.abort();
    if (signal) {
      if (signal.aborted) attachCtl.abort();
      else signal.addEventListener("abort", onParentAbort, { once: true });
    }

    let parkedAgain = false;
    let responsesComplete = false;
    let attaching = true;
    const threadId = matchedPending.threadId;
    const turnIdRef = { value: matchedPending.turnId || null };
    try {
      if (matchedPending.requestMissing) throw threadObservationLost();
      const attachRes = await openAttach(threadId, attachCtl);
      attaching = false;
      const byCallId = new Map(toolResults.map((r) => [String(r.callId), r]));
      const toAnswer = [...matchedPending.calls.values()].filter((c) => !c.answered);
      const alreadyAnswered = matchedPending.calls.size - toAnswer.length;
      let verifiedCompletion;
      for (const [index, entry] of toAnswer.entries()) {
        // 派发前取消无需保护；进入写入后取消已经不能证明请求没有送达。
        attachCtl.signal.throwIfAborted();
        const resItem = byCallId.get(entry.callId);
        const position = alreadyAnswered + index + 1;
        // 仅在服务端确认后记账。连接中断无法判定提交结果时，不允许再次发送该批次。
        try {
          await respondPendingToolCall(
            cred,
            {
              threadId,
              requestId: entry.requestId,
              content: resItem.content,
              success: !resItem.isError,
              fetchImpl,
              signal: attachCtl.signal,
              grpcUrl,
            },
            matchedPending,
          );
        } catch (error) {
          if (rejectedPendingId(error, entry.requestId)) {
            matchedPending.requestMissing = true;
            throw threadObservationLost();
          }
          if (!(error instanceof AsbRpcError) && !isPreSendTransportError(error)) {
            const started = Date.now();
            // 只记录上层取消直接中断写入的事实。网络断线后再取消观察不具备交接资格。
            const cancelled = signal?.aborted && error?.name === "AbortError";
            const ttl = sessionManager.unconfirmedPendingTtlMs;
            // 仅最后一条送达不明时，才可能用原回合终稿直接结束；整段读取期间仍由 inFlight 防重。
            if (
              index === toAnswer.length - 1 &&
              !(error instanceof InvalidToolAcknowledgementError)
            ) {
              verifiedCompletion = await observeCompletedToolTurn(
                attachRes.body,
                attachCtl,
                matchedPending,
                Math.min(5000, ttl / 2),
                () => openAttach(threadId, attachCtl, 1),
              );
              if (verifiedCompletion && !signal?.aborted) break;
            }
            matchedPending.unconfirmedAt = started;
            matchedPending.unconfirmed = new UnconfirmedToolAcknowledgementError(
              error,
              ttl - (Date.now() - started),
              position,
              matchedPending.calls.size,
            );
            if (cancelled) matchedPending.cancelledReply = replySource?.();
            // 用户取消只停止观察，不能让随后的完整历史请求绕过原批次防重。
            signal?.throwIfAborted();
            throw matchedPending.unconfirmed;
          }
          throw error;
        }
        entry.answered = true;
        entry.resultHash = toolResultHash(resItem);
        matchedPending.answeredRequestIds.add(entry.requestId);
        matchedPending.answeredCallIds.add(entry.callId);
      }
      responsesComplete = true;

      yield {
        type: "thread_ready",
        threadId,
        reused: true,
        resumedToolTurn: true,
        prewarmMs: Date.now() - startedAt,
        requestedServiceTier,
        appliedServiceTier: matchedPending.appliedServiceTier,
      };
      yield { type: "attached", threadId };

      const effectiveToolMetaMap = toolChoiceNone
        ? new Map()
        : toolMetaMap && toolMetaMap.size > 0
          ? toolMetaMap
          : matchedPending.toolMetaMap;
      const pump = pumpAttachStream({
        attachRes,
        verifiedCompletion,
        attachCtl,
        threadId,
        turnIdRef,
        appliedServiceTier: matchedPending.appliedServiceTier,
        answeredRequestIds: matchedPending.answeredRequestIds,
        answeredCallIds: matchedPending.answeredCallIds,
        activeToolMetaMap: effectiveToolMetaMap,
        priorUsage: matchedPending.lastUsage || null,
        isResumedToolTurn: true,
        priorModel: matchedPending.model,
      });
      let pumpDone = false;
      try {
        while (true) {
          const step = await pump.next();
          if (step.done) {
            pumpDone = true;
            parkedAgain = Boolean(step.value?.parkedForTools);
            break;
          }
          yield step.value;
        }
      } finally {
        if (!pumpDone) await pump.return?.().catch?.(() => {});
      }
      return;
    } catch (error) {
      // 即使回传接口明确拒绝失效 ID，已确认部分结果或缺少历史也不能重建本轮。
      const anyAnswered = [...matchedPending.calls.values()].some((call) => call.answered);
      const canColdReplayMissingPending =
        matchedPending.requestMissing ||
        (attaching && isMissingThreadError(error)) ||
        (!attaching && !responsesComplete && isMissingPendingServerRequestError(error));
      if (
        signal?.aborted ||
        !canReplayFullHistory ||
        anyAnswered ||
        !canColdReplayMissingPending ||
        explicitThreadId ||
        !inputItems?.length
      )
        throw error;
      // 带完整历史在新线程继续时，服务端可能改用新请求 ID 回放已执行的调用。
      detachedFrom = {
        threadId,
        callIds: new Set([...matchedPending.answeredCallIds, ...matchedPending.calls.keys()]),
      };
      if (previousResponseId) sessionManager.deleteChain(previousResponseId);
      previousResponseId = undefined;
    } finally {
      // 过早删除旧批次会使获准携带历史的并发请求再次接管。换线程时保持 inFlight 到交付结束。
      if (!detachedFrom && sessionManager.pendingTurns.get(threadId) === matchedPending) {
        if (!responsesComplete && (!signal?.aborted || matchedPending.unconfirmed)) {
          matchedPending.inFlight = false;
          sessionManager.pendingChanged?.();
        } else if (!parkedAgain) sessionManager.clearPendingTurn(threadId);
      }
      if (signal) signal.removeEventListener("abort", onParentAbort);
      attachCtl.abort();
      if (signal?.aborted && !parkedAgain && threadId && turnIdRef.value) {
        interruptTurn(cred, threadId, turnIdRef.value, { fetchImpl, grpcUrl }).catch(() => {});
      }
    }
  }

  // --- Path 2: Standard turn (reuse matched multi-turn thread if safe, else Prewarm -> Attach -> AddUserMessage) ---
  const cached =
    !detachedFrom &&
    !explicitThreadId &&
    !previousResponseId &&
    conversationKey &&
    latestInputItems?.length
      ? sessionManager.checkoutConversationThread(cred, conversationKey)
      : null;
  const acquire = (responseId, warmPool) =>
    sessionManager.acquireThread(cred, {
      model,
      serviceTier: requestedServiceTier,
      modelContextWindow: requestedContextWindow,
      developerInstructions,
      baseInstructions,
      dynamicTools,
      threadSource: routeThreadSource,
      serviceName: routeServiceName,
      warmPool,
      previousResponseId: responseId,
      fetchImpl,
      signal,
      grpcUrl,
    });
  // Resume 和 Attach 还未提交用户消息。进入 AddUserMessage 后即使返回 404 也不能重放。
  let dispatched = false;
  const runTurnOnThread = async function* ({
    tid,
    isReused,
    tierApplied,
    itemsToSend,
    sendDeveloperInstructions = false,
    resume = false,
    priorUsage = null,
  }) {
    // 排队输入和失效回合的完整历史只能进入独立线程，避免再次写入原线程。
    if (detachedFrom && detachedFrom.threadId === tid) {
      throw new AsbRpcError("The original tool turn is still protected", {
        httpStatus: 409,
        errorCode: "continuation_conflict",
      });
    }
    const attachCtl = new AbortController();
    const onParentAbort = () => attachCtl.abort();
    if (signal) {
      if (signal.aborted) attachCtl.abort();
      else signal.addEventListener("abort", onParentAbort, { once: true });
    }

    const turnIdRef = { value: null };
    let parkedForTools = false;
    try {
      if (resume)
        await resumeThread(cred, tid, { wait: true, fetchImpl, signal: attachCtl.signal, grpcUrl });
      const attachRes = await openAttach(tid, attachCtl);
      const clientUserMessageId = crypto.randomUUID();
      const addReq = {
        threadId: tid,
        clientUserMessageId,
        model,
        effort: clampEffortForModel(model, effort),
        input: { values: itemsToSend },
      };
      if (requestedServiceTier) {
        addReq.serviceTier = { string: requestedServiceTier };
      }
      if (reasoningSummary) {
        addReq.summary = { string: "REASONING_SUMMARY_STRING_AUTO" };
      }
      if (sendDeveloperInstructions && developerInstructions) {
        addReq.developerInstructions = String(developerInstructions);
      }
      if (outputSchema && typeof outputSchema === "object") {
        addReq.outputSchema = outputSchema;
      }

      attachCtl.signal.throwIfAborted();
      dispatched = true;
      const addRes = await callAsbUnary(RPC_METHODS.ADD_USER_MESSAGE, addReq, cred, {
        fetchImpl,
        signal: attachCtl.signal,
        grpcUrl,
      });
      turnIdRef.value = addRes?.turn?.id || null;

      yield {
        type: "thread_ready",
        threadId: tid,
        reused: isReused,
        prewarmMs: Date.now() - startedAt,
        requestedServiceTier,
        appliedServiceTier: tierApplied,
      };
      yield { type: "attached", threadId: tid };
      yield {
        type: "admitted",
        threadId: tid,
        turnId: turnIdRef.value,
        admissionOutcome: addRes?.admissionOutcome || "",
        ownerCluster: addRes?.ownerCluster || "",
        clientUserMessageId,
      };

      const pump = pumpAttachStream({
        attachRes,
        attachCtl,
        threadId: tid,
        turnIdRef,
        appliedServiceTier: tierApplied,
        answeredRequestIds: new Set(),
        answeredCallIds: detachedFrom?.callIds,
        activeToolMetaMap: toolMetaMap,
        priorUsage,
        isResumedToolTurn: false,
      });
      let pumpDone = false;
      try {
        while (true) {
          const step = await pump.next();
          if (step.done) {
            pumpDone = true;
            parkedForTools = Boolean(step.value?.parkedForTools);
            break;
          }
          yield step.value;
        }
      } finally {
        if (!pumpDone) await pump.return?.().catch?.(() => {});
      }
      return { parkedForTools };
    } finally {
      if (signal) signal.removeEventListener("abort", onParentAbort);
      attachCtl.abort();
      if (signal?.aborted && !parkedForTools && tid && turnIdRef.value) {
        interruptTurn(cred, tid, turnIdRef.value, { fetchImpl, grpcUrl }).catch(() => {});
      }
    }
  };

  const currentDevHash =
    developerInstructionsHash ||
    (developerInstructions
      ? crypto.createHash("sha256").update(String(developerInstructions)).digest("hex").slice(0, 20)
      : "");
  let selected;
  try {
    selected = cached
      ? { ...cached, reused: true }
      : explicitThreadId
        ? { threadId: explicitThreadId, reused: true, appliedServiceTier: requestedServiceTier }
        : await acquire(previousResponseId, detachedFrom ? false : effectiveWarmPool);
    const sendDevOnAdd =
      Boolean(explicitThreadId) ||
      (selected.chained && developerInstructions && selected.lastDevHash !== currentDevHash);
    yield* runTurnOnThread({
      tid: selected.threadId,
      isReused: selected.reused,
      tierApplied: selected.appliedServiceTier,
      itemsToSend: cached
        ? latestInputItems
        : selected.chained && chainedInputItems?.length
          ? chainedInputItems
          : inputItems,
      sendDeveloperInstructions: sendDevOnAdd,
      resume: Boolean(cached || selected.chained || explicitThreadId),
      priorUsage: selected.lastUsage,
    });
    return;
  } catch (err) {
    const missing = isMissingThreadError(err);
    if (!selected) throw err;
    if (selected.chained && (missing || dispatched)) sessionManager.deleteChain(previousResponseId);
    // 原因：不仅是复用线程，刚预热/待机池取出的线程也可能在 Attach 前被上游回收并返回 unknown thread；
    // 此时 AddUserMessage 尚未派发（dispatched=false），允许按 warmPool=false 冷重建一次且至多一次。
    if (
      signal?.aborted ||
      dispatched ||
      detachedFrom ||
      explicitThreadId ||
      !missing ||
      !canReplayFullHistory ||
      !inputItems?.length
    )
      throw err;
  } finally {
    if (
      matchedPending &&
      sessionManager.pendingTurns.get(matchedPending.threadId) === matchedPending
    )
      sessionManager.clearPendingTurn(matchedPending.threadId);
    if (cached)
      sessionManager.releaseConversationThread(conversationKey, {
        drop: true,
        cred,
        threadId: cached.threadId,
      });
  }
  // 缓存线程已失效，新线程必须携带完整输入，不能复用旧线程的增量或开发者指令摘要。
  const fresh = await acquire(undefined, false);
  yield* runTurnOnThread({
    tid: fresh.threadId,
    isReused: false,
    tierApplied: fresh.appliedServiceTier,
    itemsToSend: inputItems,
  });
}

const DIRECT_IMAGE_BACKGROUNDS = new Set(["transparent", "opaque", "auto"]);
const DIRECT_IMAGE_QUALITIES = new Set(["low", "medium", "high", "auto"]);
const DIRECT_IMAGE_FORMATS = new Set(["png", "jpeg", "webp"]);

// One image dispatch per request. The caller owns retry policy.
export async function callDirectCodexImages(
  cred,
  reqData,
  {
    fetchImpl = fetch,
    signal,
    generationsUrl = CHATGPT_CODEX_IMAGES_GEN_URL,
    editsUrl = CHATGPT_CODEX_IMAGES_EDIT_URL,
  } = {},
) {
  const isEdit = Boolean(
    reqData?.isEdit && Array.isArray(reqData?.inputImages) && reqData.inputImages.length > 0,
  );
  const targetUrl = isEdit ? editsUrl : generationsUrl;
  const headers = buildAsbHeaders(cred, "application/json");

  let prompt = String(reqData?.prompt || "").trim();
  const payload = {
    prompt,
    model: reqData?.model || DEFAULT_IMAGE_MODEL_ID,
  };
  const n = Number(reqData?.n || 0);
  if (Number.isInteger(n) && n >= 1 && n <= 4) payload.n = n;
  if (reqData?.size && typeof reqData.size === "string") payload.size = reqData.size.trim();
  const q = String(reqData?.quality || "")
    .trim()
    .toLowerCase();
  if (DIRECT_IMAGE_QUALITIES.has(q)) payload.quality = q;
  const bg = String(reqData?.background || "")
    .trim()
    .toLowerCase();
  if (DIRECT_IMAGE_BACKGROUNDS.has(bg)) payload.background = bg;
  const fmtRaw = String(reqData?.outputFormat || "")
    .trim()
    .toLowerCase();
  const fmt = fmtRaw === "jpg" ? "jpeg" : fmtRaw;
  if (DIRECT_IMAGE_FORMATS.has(fmt)) payload.output_format = fmt;
  if (reqData?.gif && typeof reqData.gif === "object" && !Array.isArray(reqData.gif)) {
    payload.gif = reqData.gif;
  }

  if (isEdit) {
    const images = reqData.inputImages.map((url) => ({ image_url: url }));
    if (reqData.maskImage) {
      images.push({ image_url: reqData.maskImage });
      payload.prompt = `${prompt}\n\nNote: the final attached image is an edit mask; modify only the masked/transparent region and preserve the rest.`;
    }
    payload.images = images;
  }

  let res;
  try {
    res = await fetchImpl(targetUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal,
      redirect: "error",
    });
  } catch (err) {
    if (signal?.aborted || err?.name === "AbortError") throw err;
    const wrapped = new AsbRpcError(
      `Direct Codex Images network error: ${err?.message || String(err)}`,
      {
        httpStatus: 502,
        errorCode: "direct_image_network_error",
      },
    );

    throw wrapped;
  }

  const rawText = await res.text();
  let parsed = null;
  try {
    parsed = rawText ? JSON.parse(rawText) : null;
  } catch {
    parsed = null;
  }

  const retryAfter = res.headers?.get?.("retry-after") || undefined;
  const activeLimit = res.headers?.get?.("x-codex-active-limit") || "";
  const requestId =
    res.headers?.get?.("x-codex-imagegen-request-id") ||
    res.headers?.get?.("x-oai-request-id") ||
    "";

  if (!res.ok) {
    const errObj = parsed?.error && typeof parsed.error === "object" ? parsed.error : null;
    const msg =
      errObj?.message ||
      (typeof parsed?.detail === "string" ? parsed.detail : "") ||
      (typeof parsed?.message === "string" ? parsed.message : "") ||
      `Direct Codex Images HTTP ${res.status}`;
    const rpcErr = new AsbRpcError(msg, {
      httpStatus: res.status,
      errorType: errObj?.type || undefined,
      errorCode: errObj?.code || undefined,
      param: errObj?.param || undefined,
      retryAfter,
      signIn: res.status === 401 ? "expired" : undefined,
      body: parsed ?? rawText.slice(0, 400),
    });
    throw rpcErr;
  }

  if (!parsed || !Array.isArray(parsed.data) || parsed.data.length === 0) {
    const emptyErr = new AsbRpcError("Direct Codex Images returned an empty or non-JSON response", {
      httpStatus: 502,
      errorCode: "direct_image_empty",
      body: rawText.slice(0, 400),
    });

    throw emptyErr;
  }

  return {
    payload: parsed,
    meta: {
      route: "direct",
      endpoint: targetUrl,
      activeLimit,
      requestId,
      primaryUsedPercent: res.headers?.get?.("x-codex-primary-used-percent") || "",
      primaryWindowMinutes: res.headers?.get?.("x-codex-primary-window-minutes") || "",
    },
  };
}
