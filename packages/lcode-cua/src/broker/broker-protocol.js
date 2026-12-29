import { randomUUID } from "node:crypto";
import { HELPER_CONTROL_PROTOCOL } from "../contracts/broker-helper-constants.js";

export const BROKER_SOCKET_ENV = "LCODE_CUA_PERMISSION_BROKER_SOCKET";
export const BROKER_UNAVAILABLE_ENV = "LCODE_CUA_PERMISSION_BROKER_UNAVAILABLE";
export const BROKER_CAPABILITY_ENV = "LCODE_CUA_PERMISSION_BROKER_CAPABILITY";
export const BROKER_GENERATION_ENV = "LCODE_CUA_PERMISSION_BROKER_GENERATION";

export const BROKER_PROTOCOL_ID = "lcode.cua/broker";
export const BROKER_PROTOCOL_VERSION = 1;
export const MAX_BROKER_REQUEST_BYTES = 1024 * 1024;
export const MAX_BROKER_RESPONSE_BYTES = 32 * 1024 * 1024;

const MAX_HELPER_BOOTSTRAP_NONCE_BYTES = 256;
const MAX_HELPER_BOOTSTRAP_CAPABILITY_BYTES = 4096;
const BROKER_METHODS = new Set([
  "ping",
  "broker_info",
  "permission_status",
  "execute",
  "close_session",
  "shutdown",
]);
const READ_ONLY_BROKER_METHODS = new Set(["ping", "broker_info", "permission_status"]);
// permission_status 是既有 macOS 本机签名身份通道的只读查询；它不触发授权提示或输入，
// 因此与健康探测同样允许无 wire capability。所有有副作用的方法仍强制凭据。
export const ANONYMOUS_BROKER_METHODS = new Set(["ping", "broker_info", "permission_status"]);
const REQUEST_KEYS = new Set([
  "id",
  "protocol",
  "version",
  "capability",
  "generation",
  "method",
  "params",
]);

export class BrokerError extends Error {
  constructor(message, options = {}) {
    super(message ?? "Computer Use broker is unavailable.");
    this.name = "BrokerError";
    this.code = options.code ?? "unavailable";
    if (options.details !== undefined) this.details = options.details;
    if (options.possiblySent !== undefined) this.possiblySent = options.possiblySent;
    if (options.retryable !== undefined) this.retryable = options.retryable;
  }
}

export class CuaHelperError extends Error {
  constructor(message, options = {}) {
    super(message ?? "Computer Use Helper is unavailable.");
    this.name = "CuaHelperError";
    this.code = options.code ?? "helper_unavailable";
    if (options.details !== undefined) this.details = options.details;
    if (options.possiblySent !== undefined) this.possiblySent = options.possiblySent;
    if (options.retryable !== undefined) this.retryable = options.retryable;
  }
}

export function isCuaHelperError(value) {
  return value instanceof CuaHelperError;
}

export function isPlainBrokerObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function hasExactBrokerKeys(value, required, optional = new Set()) {
  const keys = Object.keys(value);
  if (keys.length < required.size || keys.length > required.size + optional.size) return false;
  for (const key of required) {
    if (!Object.hasOwn(value, key)) return false;
  }
  return keys.every((key) => required.has(key) || optional.has(key));
}

function isBoundedBootstrapString(value, maxBytes) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value === value.trim() &&
    Buffer.byteLength(value, "utf8") <= maxBytes
  );
}

function isBootstrapPid(value) {
  return Number.isSafeInteger(value) && value > 0;
}

export function parseHelperBootstrapRequest(value) {
  if (
    !isPlainBrokerObject(value) ||
    !hasExactBrokerKeys(value, new Set(["protocol", "type", "pid", "nonce"])) ||
    value.protocol !== HELPER_CONTROL_PROTOCOL ||
    value.type !== "bootstrap_request" ||
    !isBootstrapPid(value.pid) ||
    !isBoundedBootstrapString(value.nonce, MAX_HELPER_BOOTSTRAP_NONCE_BYTES)
  ) {
    return undefined;
  }
  return value;
}

export function createHelperBootstrapRequest(options = {}) {
  const request = {
    protocol: HELPER_CONTROL_PROTOCOL,
    type: "bootstrap_request",
    pid: options.pid,
    nonce: options.nonce ?? randomUUID(),
  };
  if (!parseHelperBootstrapRequest(request)) {
    throw new CuaHelperError("Helper credential bootstrap request is invalid.", {
      code: "invalid_request",
    });
  }
  return request;
}

export function parseHelperBootstrapCredentials(value) {
  if (
    !isPlainBrokerObject(value) ||
    !hasExactBrokerKeys(
      value,
      new Set(["protocol", "type", "pid", "nonce", "capability", "generation"]),
    ) ||
    value.protocol !== HELPER_CONTROL_PROTOCOL ||
    value.type !== "bootstrap_credentials" ||
    !isBootstrapPid(value.pid) ||
    !isBoundedBootstrapString(value.nonce, MAX_HELPER_BOOTSTRAP_NONCE_BYTES) ||
    !isBoundedBootstrapString(value.capability, MAX_HELPER_BOOTSTRAP_CAPABILITY_BYTES) ||
    !Number.isSafeInteger(value.generation) ||
    value.generation < 0
  ) {
    return undefined;
  }
  return value;
}

export function createHelperBootstrapCredentials(options = {}) {
  const credentials = {
    protocol: HELPER_CONTROL_PROTOCOL,
    type: "bootstrap_credentials",
    pid: options.pid,
    nonce: options.nonce,
    capability: options.capability,
    generation: options.generation,
  };
  if (!parseHelperBootstrapCredentials(credentials)) {
    throw new CuaHelperError("Helper credential bootstrap response is invalid.", {
      code: "invalid_request",
    });
  }
  return credentials;
}

function isRequestId(value) {
  return (
    (typeof value === "string" && value.length > 0) || (Number.isSafeInteger(value) && value >= 0)
  );
}

function isCredentialPair(capability, generation) {
  if (capability === null || generation === null) return capability === null && generation === null;
  return (
    typeof capability === "string" &&
    capability.length > 0 &&
    capability === capability.trim() &&
    Number.isSafeInteger(generation) &&
    generation >= 0
  );
}

export function isBrokerMethod(method) {
  return typeof method === "string" && BROKER_METHODS.has(method);
}

export function isReadOnlyBrokerMethod(method) {
  return typeof method === "string" && READ_ONLY_BROKER_METHODS.has(method);
}

export function validateBrokerRequest(value) {
  if (!isPlainBrokerObject(value) || !hasExactBrokerKeys(value, REQUEST_KEYS)) {
    throw new BrokerError("Invalid Computer Use broker request.", { code: "invalid_request" });
  }
  if (
    !isRequestId(value.id) ||
    value.protocol !== BROKER_PROTOCOL_ID ||
    value.version !== BROKER_PROTOCOL_VERSION ||
    !isCredentialPair(value.capability, value.generation) ||
    !isBrokerMethod(value.method) ||
    !isPlainBrokerObject(value.params)
  ) {
    throw new BrokerError("Invalid Computer Use broker request.", { code: "invalid_request" });
  }
  if (
    value.capability === null &&
    (!ANONYMOUS_BROKER_METHODS.has(value.method) || value.generation !== null)
  ) {
    throw new BrokerError("Computer Use broker authorization is required.", {
      code: "not_authorized",
    });
  }
  return value;
}

function parseRequestLineOrThrow(line) {
  if (typeof line !== "string" || line.length === 0 || line.includes("\n") || line.includes("\r")) {
    throw new BrokerError("Invalid Computer Use broker request.", { code: "invalid_request" });
  }
  if (Buffer.byteLength(line, "utf8") > MAX_BROKER_REQUEST_BYTES) {
    throw new BrokerError("Computer Use broker request exceeded the 1 MiB limit.", {
      code: "request_too_large",
    });
  }
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    throw new BrokerError("Invalid Computer Use broker request.", { code: "invalid_request" });
  }
  return validateBrokerRequest(value);
}

export function parseRequestLine(line) {
  try {
    return parseRequestLineOrThrow(line);
  } catch {
    return undefined;
  }
}

export function okResponse(result, options = {}) {
  return {
    ...(options.id !== undefined ? { id: options.id } : {}),
    ok: true,
    result: result === undefined ? null : result,
    ...(options.responseMeta !== undefined ? { responseMeta: options.responseMeta } : {}),
  };
}

export function errorResponse(message, options = {}) {
  return {
    ...(options.id !== undefined ? { id: options.id } : {}),
    ok: false,
    error: {
      code: options.code ?? "internal_error",
      message:
        typeof message === "string" && message.length > 0
          ? message
          : "Computer Use Helper request failed.",
      ...(options.details !== undefined ? { details: options.details } : {}),
      ...(options.possiblySent !== undefined ? { possibly_sent: options.possiblySent } : {}),
      ...(options.retryable !== undefined ? { retryable: options.retryable } : {}),
    },
  };
}

export function errorResponseFromException(error, options = {}) {
  const known = error instanceof BrokerError || error instanceof CuaHelperError;
  return errorResponse(error instanceof Error ? error.message : String(error), {
    ...options,
    code: known ? error.code : (options.code ?? "internal_error"),
    details: known ? error.details : options.details,
    possiblySent: known ? error.possiblySent : options.possiblySent,
    retryable: known ? error.retryable : options.retryable,
  });
}

export function serializeResponse(response) {
  let line;
  try {
    line = JSON.stringify(response);
  } catch {
    throw new CuaHelperError("Computer Use broker response is not JSON serializable.", {
      code: "invalid_response",
    });
  }
  if (typeof line !== "string") {
    throw new CuaHelperError("Computer Use broker response is invalid.", {
      code: "invalid_response",
    });
  }
  if (Buffer.byteLength(line, "utf8") > MAX_BROKER_RESPONSE_BYTES) {
    throw new CuaHelperError("Computer Use broker response exceeded the 32 MiB limit.", {
      code: "response_too_large",
    });
  }
  return `${line}\n`;
}

export async function dispatchRequest(backend, request, connectionSignal) {
  let validated;
  try {
    validated = validateBrokerRequest(request);
  } catch (error) {
    return errorResponseFromException(error, {
      id: isPlainBrokerObject(request) && isRequestId(request.id) ? request.id : undefined,
    });
  }

  const anonymous = validated.capability === null;
  try {
    if (!anonymous) {
      if (
        typeof backend?.authorize !== "function" ||
        (await backend.authorize(validated)) !== true
      ) {
        throw new BrokerError("Computer Use broker authorization failed.", {
          code: "not_authorized",
        });
      }
    }
    const context = {
      request: validated,
      ...(connectionSignal ? { connectionSignal } : {}),
      anonymous,
      readOnly: isReadOnlyBrokerMethod(validated.method),
    };
    let result;
    if (typeof backend?.[validated.method] === "function") {
      result = await backend[validated.method](validated.params, context);
    } else if (typeof backend?.dispatch === "function") {
      result = await backend.dispatch(validated.method, validated.params, context);
    } else {
      throw new CuaHelperError("Computer Use broker method is unavailable.", {
        code: "method_unavailable",
      });
    }
    if (
      isPlainBrokerObject(result) &&
      Object.hasOwn(result, "responseMeta") &&
      hasExactBrokerKeys(result, new Set(["result"]), new Set(["responseMeta"]))
    ) {
      return okResponse(result.result, {
        id: validated.id,
        responseMeta: result.responseMeta,
      });
    }
    return okResponse(result, { id: validated.id });
  } catch (error) {
    return errorResponseFromException(error, { id: validated.id });
  }
}

export async function handleRequestLine(backend, line, connectionSignal) {
  let request;
  try {
    request = parseRequestLineOrThrow(line);
  } catch (error) {
    return errorResponseFromException(error);
  }
  return await dispatchRequest(backend, request, connectionSignal);
}
