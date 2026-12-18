import type { RoutingError } from "@lcode/provider";
import {
  PROVIDER_OAUTH_TICKET_EXPIRY_HEADER,
  PROVIDER_ROUTING_FAILOVER_HEADER,
} from "@lcode/shared";
import type { ServerResponse } from "node:http";
import { createServiceLogger } from "#src/foundation/logger/serviceLogger.js";

export const logger = createServiceLogger("provider-account-transport");

export function sanitizeLoopbackErrorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{1,47}$/u.test(code) ? code : undefined;
}

export function sanitizeLoopbackErrorKind(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === "string" && /^[A-Za-z][A-Za-z0-9_]{1,47}$/u.test(name) ? name : "other";
}

export function reportLoopbackListening(port: number, forwardOAuthTicketExpiry: boolean): void {
  logger.info(undefined, "OAuth loopback transport listening", {
    port,
    ...(forwardOAuthTicketExpiry ? { forwardOAuthTicketExpiry: true } : {}),
  });
}

export function reportLoopbackRebind(
  reason:
    | "startup-bind-failed"
    | "startup-probe-failed"
    | "listener-closed"
    | "listener-error"
    | "health-probe-failed",
  details: {
    port?: number;
    attempt?: number;
    unansweredIssues?: number;
    error?: unknown;
  },
): void {
  const errorCode =
    details.error !== undefined ? sanitizeLoopbackErrorCode(details.error) : undefined;
  const errorKind =
    details.error !== undefined ? sanitizeLoopbackErrorKind(details.error) : undefined;
  logger.warn(undefined, "OAuth loopback listener unhealthy; rebinding", {
    reason,
    ...(details.port !== undefined ? { port: details.port } : {}),
    ...(details.attempt !== undefined ? { attempt: details.attempt } : {}),
    ...(details.unansweredIssues !== undefined
      ? { unansweredIssues: details.unansweredIssues }
      : {}),
    ...(errorCode ? { errorCode } : {}),
    ...(errorKind ? { errorKind } : {}),
  });
}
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

const FORWARDED_RESPONSE_HEADERS = [
  "content-type",
  "retry-after",
  "retry-after-ms",
  "x-lcode-rate-limit-scope",
  "x-lcode-credit-exhausted",
  "x-lcode-quota-reset-at",
  PROVIDER_ROUTING_FAILOVER_HEADER,
  "x-zcode-connection-id",
  "x-zcode-routing-strategy",
  "x-zcode-routing-reason",
] as const;

const OAUTH_ONLY_ROUTING_HEADERS = new Set<string>([
  "x-lcode-credit-exhausted",
  PROVIDER_ROUTING_FAILOVER_HEADER,
]);

export function pickForwardedTransportHeaders(
  headers: Pick<Headers, "get">,
  options?: { apiKeyRelay?: boolean },
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    // 外部 API Key 供应商通过桌面 relay 返回时，禁止透传仅属本机 OAuth Host 的内部路由/信用标记。
    if (options?.apiKeyRelay && OAUTH_ONLY_ROUTING_HEADERS.has(name)) continue;
    const value = headers.get(name);
    if (value) out[name] = value;
  }
  return out;
}

const SAFE_HEADER_ID_PATTERN = /^[a-z0-9_.:-]{1,64}$/iu;
const SAFE_MODEL_ID_PATTERN = /^[a-z0-9_./:-]{1,128}$/iu;

function readSafeHeaderIdentifier(
  headers: Pick<Headers, "get">,
  headerName: string,
): string | undefined {
  const raw = headers.get(headerName)?.trim();
  return raw && SAFE_HEADER_ID_PATTERN.test(raw) ? raw : undefined;
}

export function reportDriverErrorResponse(
  channelId: string,
  response: Pick<Response, "status" | "headers">,
  apiKeyRelay?: boolean,
  detachedContinuation?: boolean,
  modelId?: string,
) {
  if (apiKeyRelay || response.status < 400) return;
  const driverErrorCode = readSafeHeaderIdentifier(response.headers, "x-lcode-driver-error-code");
  const rawScope = response.headers.get("x-lcode-rate-limit-scope")?.trim();
  const rateLimitScope = rawScope && /^[a-z_]{1,24}$/iu.test(rawScope) ? rawScope : undefined;
  // 原因：多账号 OAuth 通道发生 4xx（如 WorkBuddy 11133）时旧日志仅记 channelId 与 status，无法归因具体故障账号连接。
  // 修复依据：仅按严格标识符白名单附加票据 modelId 与本地路由响应头元数据，拒绝任何空白符或任意正文/凭据落盘。
  const rawModel = modelId?.trim();
  const safeModelId = rawModel && SAFE_MODEL_ID_PATTERN.test(rawModel) ? rawModel : undefined;
  const connectionId = readSafeHeaderIdentifier(response.headers, "x-zcode-connection-id");
  const routingStrategy = readSafeHeaderIdentifier(response.headers, "x-zcode-routing-strategy");
  const routingReason = readSafeHeaderIdentifier(response.headers, "x-zcode-routing-reason");
  logger.warn(undefined, "OAuth model driver returned error response", {
    channelId,
    ...(safeModelId ? { modelId: safeModelId } : {}),
    responseStatus: response.status,
    ...(driverErrorCode ? { driverErrorCode } : {}),
    ...(rateLimitScope ? { rateLimitScope } : {}),
    ...(connectionId ? { connectionId } : {}),
    ...(routingStrategy ? { routingStrategy } : {}),
    ...(routingReason ? { routingReason } : {}),
    ...(detachedContinuation ? { detachedContinuation: true } : {}),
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
