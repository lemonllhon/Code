import type { RoutingError } from "@lcode/provider";
import { PROVIDER_OAUTH_TICKET_EXPIRY_HEADER } from "@lcode/shared";
import type { ServerResponse } from "node:http";
import { createServiceLogger } from "#src/foundation/logger/serviceLogger.js";

export const logger = createServiceLogger("provider-account-transport");
export function rejectInvalidModelRequest(
  response: ServerResponse,
  status: 400 | 413,
  message: string,
) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(
    JSON.stringify({
      error: {
        code: "invalid_model_request",
        type: "invalid_request_error",
        message,
        retryable: false,
      },
    }),
  );
}

export function reportTransportFailure(
  error: unknown,
  phase: string,
  channelId?: string,
  responseStatus?: number,
  apiKeyRelay?: boolean,
) {
  const name = (error as { name?: unknown } | null)?.name;
  const errorKind =
    [
      "Error",
      "TypeError",
      "RangeError",
      "AbortError",
      "TimeoutError",
      "ToolSchemaCompatibilityError",
    ].find((value) => value === name) ?? "other";
  const diagnostic = { phase, errorKind };
  // 通用 catch 过去既无原因也无日志；仅记录固定类别，禁止输出原异常中的票据、Token 或路径。
  logger.error(
    undefined,
    apiKeyRelay ? "Desktop API model transport failed" : "OAuth model transport failed",
    {
      channelId,
      responseStatus,
      ...diagnostic,
    },
  );
  return diagnostic;
}

export function reportTicketExpiry(
  channelId: string,
  stage: string,
  elapsedMs: number,
  requestId: unknown,
) {
  // 仅接受 CLI 生成的 UUID，避免将任意头值或票据材料写入日志。
  logger.info(undefined, "OAuth ticket expired before dispatch", {
    channelId,
    stage,
    elapsedMs: Math.floor(elapsedMs),
    dispatch: "unsent",
    ...(typeof requestId === "string" &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(requestId)
      ? { requestId }
      : {}),
  });
}

export function writeRoutingFailure(
  response: ServerResponse,
  error: RoutingError,
  now: number,
  expired: boolean,
) {
  response.writeHead(error.retryable ? 503 : 409, {
    "content-type": "application/json",
    "x-zcode-routing-reason": error.code,
    ...(expired ? { [PROVIDER_OAUTH_TICKET_EXPIRY_HEADER]: "1" } : {}),
    ...(error.details.retryAt !== undefined
      ? {
          "retry-after": String(Math.max(0, Math.ceil((error.details.retryAt - now) / 1000))),
        }
      : {}),
  });
  response.end(
    JSON.stringify({
      error: {
        code: error.code,
        type: "routing_error",
        message: error.code,
        retryable: error.retryable,
        routing: error.details,
      },
    }),
  );
}
