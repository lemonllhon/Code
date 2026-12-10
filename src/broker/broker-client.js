import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { TextDecoder } from "node:util";
import {
  ANONYMOUS_BROKER_METHODS,
  BROKER_PROTOCOL_ID,
  BROKER_PROTOCOL_VERSION,
  BrokerError,
  MAX_BROKER_REQUEST_BYTES,
  MAX_BROKER_RESPONSE_BYTES,
  hasExactBrokerKeys,
  isPlainBrokerObject,
  isReadOnlyBrokerMethod,
  validateBrokerRequest,
} from "./broker-protocol.js";

export const DEFAULT_CALL_TIMEOUT_MS = 5000;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export function normalizePositiveTimeout(value, fallback, name) {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) {
    throw new BrokerError(`${name} must be a positive finite number.`, {
      code: "invalid_request",
    });
  }
  return value;
}

export function normalizeNonNegativeTimeout(value, fallback, name) {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < 0) {
    throw new BrokerError(`${name} must be a non-negative finite number.`, {
      code: "invalid_request",
    });
  }
  return value;
}

function transportError(message, code, method, sent, details) {
  return new BrokerError(message, {
    code,
    details,
    possiblySent: sent && !isReadOnlyBrokerMethod(method),
    retryable: isReadOnlyBrokerMethod(method),
  });
}

function serializeRequest(args, allowAnonymous) {
  const method = args?.method;
  const capability = allowAnonymous ? (args.capability ?? null) : args?.capability;
  const generation = allowAnonymous ? (args.generation ?? null) : args?.generation;
  const frame = validateBrokerRequest({
    id: randomUUID(),
    protocol: BROKER_PROTOCOL_ID,
    version: BROKER_PROTOCOL_VERSION,
    capability,
    generation,
    method,
    params: args?.params ?? {},
  });
  let line;
  try {
    line = JSON.stringify(frame);
  } catch {
    throw new BrokerError("Computer Use broker request is not JSON serializable.", {
      code: "invalid_request",
    });
  }
  if (Buffer.byteLength(line, "utf8") > MAX_BROKER_REQUEST_BYTES) {
    throw new BrokerError("Computer Use broker request exceeded the 1 MiB limit.", {
      code: "request_too_large",
      possiblySent: false,
      retryable: isReadOnlyBrokerMethod(method),
    });
  }
  return { frame, wire: `${line}\n` };
}

function parseResponseLine(line, expectedId) {
  if (typeof line !== "string" || line.length === 0 || line.includes("\n") || line.includes("\r")) {
    throw new BrokerError("Computer Use broker returned an invalid response.", {
      code: "invalid_response",
    });
  }
  let response;
  try {
    response = JSON.parse(line);
  } catch {
    throw new BrokerError("Computer Use broker returned a non-JSON response.", {
      code: "invalid_response",
    });
  }
  if (
    !isPlainBrokerObject(response) ||
    response.id !== expectedId ||
    typeof response.ok !== "boolean"
  ) {
    throw new BrokerError("Computer Use broker returned an invalid response envelope.", {
      code: "invalid_response",
    });
  }
  if (response.ok) {
    if (
      !hasExactBrokerKeys(response, new Set(["id", "ok", "result"]), new Set(["responseMeta"])) ||
      (Object.hasOwn(response, "responseMeta") && !isPlainBrokerObject(response.responseMeta))
    ) {
      throw new BrokerError("Computer Use broker returned an invalid success response.", {
        code: "invalid_response",
      });
    }
    return response;
  }
  if (
    !hasExactBrokerKeys(response, new Set(["id", "ok", "error"])) ||
    !isPlainBrokerObject(response.error)
  ) {
    throw new BrokerError("Computer Use broker returned an invalid error response.", {
      code: "invalid_response",
    });
  }
  const error = response.error;
  if (
    !hasExactBrokerKeys(
      error,
      new Set(["code", "message"]),
      new Set(["details", "possibly_sent", "retryable"]),
    ) ||
    typeof error.code !== "string" ||
    error.code.length === 0 ||
    typeof error.message !== "string" ||
    error.message.length === 0 ||
    (Object.hasOwn(error, "possibly_sent") && typeof error.possibly_sent !== "boolean") ||
    (Object.hasOwn(error, "retryable") && typeof error.retryable !== "boolean")
  ) {
    throw new BrokerError("Computer Use broker returned an invalid error payload.", {
      code: "invalid_response",
    });
  }
  return response;
}

export async function callBrokerMethodInternal(args, allowAnonymous) {
  const socketPath = typeof args?.socketPath === "string" ? args.socketPath.trim() : "";
  if (!socketPath) {
    throw new BrokerError("Computer Use broker socket path is required.", {
      code: "invalid_request",
      possiblySent: false,
    });
  }
  const timeoutMs = normalizePositiveTimeout(args.timeoutMs, DEFAULT_CALL_TIMEOUT_MS, "timeoutMs");
  const { frame, wire } = serializeRequest(args, allowAnonymous);
  const signal = args.signal;
  if (signal?.aborted) {
    throw transportError(
      "Computer Use broker request was aborted.",
      "aborted",
      frame.method,
      false,
    );
  }

  return await new Promise((resolve, reject) => {
    let settled = false;
    let sent = false;
    let responseBytes = 0;
    const responseChunks = [];
    const socket = createConnection(socketPath);

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
      socket.removeAllListeners();
      socket.destroy();
    };
    const settle = (error, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve(value);
    };
    const failTransport = (message, code, details) =>
      settle(transportError(message, code, frame.method, sent, details));
    const onAbort = () => failTransport("Computer Use broker request was aborted.", "aborted");
    const timer = setTimeout(
      () => failTransport("Computer Use broker request timed out.", "timeout"),
      timeoutMs,
    );

    signal?.addEventListener?.("abort", onAbort, { once: true });
    socket.setNoDelay(true);
    socket.once("connect", () => {
      try {
        socket.write(wire);
        sent = true;
      } catch (error) {
        failTransport("Computer Use broker request could not be written.", "unavailable", {
          cause: error instanceof Error ? (error.code ?? error.name) : typeof error,
        });
      }
    });
    socket.on("data", (chunk) => {
      if (settled) return;
      const newline = chunk.indexOf(0x0a);
      const lineChunk = newline < 0 ? chunk : chunk.subarray(0, newline);
      responseBytes += lineChunk.length;
      if (responseBytes > MAX_BROKER_RESPONSE_BYTES) {
        failTransport(
          "Computer Use broker response exceeded the 32 MiB limit.",
          "response_too_large",
        );
        return;
      }
      responseChunks.push(lineChunk);
      if (newline < 0) return;
      if (newline !== chunk.length - 1) {
        failTransport(
          "Computer Use broker returned more than one response frame.",
          "invalid_response",
        );
        return;
      }
      let line;
      try {
        line = utf8Decoder.decode(Buffer.concat(responseChunks, responseBytes));
      } catch {
        failTransport("Computer Use broker returned invalid UTF-8.", "invalid_response");
        return;
      }
      let response;
      try {
        response = parseResponseLine(line, frame.id);
      } catch (error) {
        const protocolError =
          error instanceof BrokerError
            ? error
            : new BrokerError("Computer Use broker returned an invalid response.", {
                code: "invalid_response",
              });
        protocolError.possiblySent = sent && !isReadOnlyBrokerMethod(frame.method);
        protocolError.retryable = isReadOnlyBrokerMethod(frame.method);
        settle(protocolError);
        return;
      }
      if (!response.ok) {
        settle(
          new BrokerError(response.error.message, {
            code: response.error.code,
            details: response.error.details,
            possiblySent: response.error.possibly_sent,
            retryable: response.error.retryable,
          }),
        );
        return;
      }
      settle(undefined, response.result);
    });
    socket.once("error", (error) => {
      failTransport("Computer Use broker is unavailable.", "unavailable", {
        cause: error instanceof Error ? (error.code ?? error.name) : typeof error,
      });
    });
    socket.once("close", () => {
      if (!settled) {
        failTransport("Computer Use broker closed before replying.", "unavailable");
      }
    });
  });
}

export async function callBrokerMethod(args) {
  return await callBrokerMethodInternal(args, ANONYMOUS_BROKER_METHODS.has(args?.method));
}
