import { randomBytes } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { AuthWireProtocol } from "@lcode/provider-node";
import { RoutingError } from "@lcode/provider";
import {
  PROVIDER_ACCOUNT_RELAY_MAX_BODY_BYTES,
  PROVIDER_API_RELAY_KEY_ID_HEADER,
  PROVIDER_API_RELAY_FAILURE_HEADER,
  PROVIDER_API_RELAY_UNAVAILABLE,
  routingUsageSchema,
  type ProviderApiRelayTarget,
  type RoutingInvocation,
  type RoutingUsage,
} from "@lcode/shared";
import { createServiceLogger } from "#src/foundation/logger/serviceLogger.js";

const logger = createServiceLogger("provider-account-transport");
function rejectInvalidModelRequest(response: ServerResponse, status: 400 | 413, message: string) {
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

function reportTransportFailure(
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

const TICKET_CAPACITY = 4096,
  TICKET_TTL_MS = 5 * 60_000;
interface Ticket {
  channelId: string;
  modelId: string;
  protocol: AuthWireProtocol;
  expires: number;
  used?: boolean;
  active?: boolean;
  feedbackComplete?: boolean;
  sessionId?: string;
  routingInvocation?: RoutingInvocation;
  apiKeyRelay?: { target: ProviderApiRelayTarget; generation: number };
}
export class ProviderAccountTransport {
  #server?: Server;
  #ready?: Promise<string>;
  readonly #tickets = new Map<string, Ticket>();
  readonly #controllers = new Set<AbortController>();
  #disposing = false;
  constructor(
    private readonly execute: (ticket: Ticket, request: Request) => Promise<Response>,
    private readonly feedback?: (ticket: Ticket, usage: RoutingUsage) => void | Promise<void>,
    private readonly now: () => number = Date.now,
  ) {}
  async issue(
    channelId: string,
    modelId: string,
    protocol: AuthWireProtocol,
    sessionId?: string,
    routingInvocation?: RoutingInvocation,
    apiKeyRelay?: Ticket["apiKeyRelay"],
  ) {
    const baseURL = await (this.#ready ??= this.#start());
    for (const [key, ticket] of this.#tickets)
      if (!ticket.active && ticket.expires < this.now()) this.#tickets.delete(key);
    if (this.#tickets.size >= TICKET_CAPACITY) {
      const terminal = [...this.#tickets].find(
        ([, ticket]) => ticket.used && !ticket.active && ticket.feedbackComplete,
      );
      if (terminal) this.#tickets.delete(terminal[0]);
      else throw new RoutingError("quota-owner-capacity", { phase: "admission" });
    }
    const apiKey = randomBytes(32).toString("hex");
    this.#tickets.set(apiKey, {
      channelId,
      modelId,
      protocol,
      sessionId,
      routingInvocation,
      apiKeyRelay,
      expires: this.now() + TICKET_TTL_MS,
    });
    return { baseURL, apiKey };
  }
  #start(): Promise<string> {
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => {
        void (async () => {
          let activeTicket: Ticket | undefined;
          let ticket: Ticket | undefined;
          let phase = "admission";
          let responseStatus: number | undefined;
          let clientDisconnected = false;
          let upstreamStreamErrored = false;
          const controller = new AbortController();
          this.#controllers.add(controller);
          res.on("close", () => {
            if (!res.writableFinished) {
              if (!upstreamStreamErrored) clientDisconnected = true;
              controller.abort();
            }
          });
          try {
            const token =
              req.headers.authorization?.replace(/^Bearer /u, "") ??
              String(req.headers["x-api-key"] ?? "");
            ticket = this.#tickets.get(token);
            const path = req.url?.split("?")[0];
            const usageFeedback =
              path === "/v1/routing/usage" && this.feedback && ticket?.routingInvocation;
            const expected =
              ticket?.protocol === "anthropic-messages"
                ? "/v1/messages"
                : ticket?.protocol === "openai-responses"
                  ? "/v1/responses"
                  : "/v1/chat/completions";
            if (
              !ticket ||
              (!ticket.active && ticket.expires < this.now()) ||
              (!usageFeedback && ticket.used) ||
              req.method !== "POST" ||
              (path !== expected && !usageFeedback)
            ) {
              res.writeHead(403);
              res.end();
              return;
            }
            const parts: Buffer[] = [];
            let size = 0;
            for await (const chunk of req.iterator({ destroyOnReturn: false })) {
              size += chunk.length;
              if (size > PROVIDER_ACCOUNT_RELAY_MAX_BODY_BYTES) {
                // 直接关闭还有未读数据的连接会让 Windows 客户端收到 ECONNRESET，丢掉 413。
                // 丢弃剩余字节，沿用 HTTP 服务的请求超时；此处不再缓冲正文。
                req.resume();
                rejectInvalidModelRequest(res, 413, "OAuth model request exceeds 32 MiB.");
                return;
              }
              parts.push(Buffer.from(chunk));
            }
            const body = Buffer.concat(parts);
            let payload: unknown;
            try {
              payload = JSON.parse(body.toString("utf8"));
            } catch (error) {
              if (!(error instanceof SyntaxError)) throw error;
              rejectInvalidModelRequest(res, 400, "OAuth request body must be valid JSON.");
              return;
            }
            if (usageFeedback) {
              phase = "feedback";
              const usage = routingUsageSchema.safeParse(payload);
              if (!usage.success) {
                res.writeHead(400);
                res.end();
                return;
              }
              await this.feedback!(ticket, usage.data);
              if (usage.data.outcome) ticket.feedbackComplete = true;
              res.writeHead(204);
              res.end();
              return;
            }
            if (
              !payload ||
              typeof payload !== "object" ||
              !("model" in payload) ||
              payload.model !== ticket.modelId
            ) {
              rejectInvalidModelRequest(res, 400, "OAuth request model must match its ticket.");
              return;
            }
            // 会话作用域留在票据中。工作区路径可能含中文，写进 Headers 会在派发前抛出 ByteString 错误。
            // 仅转发允许的模型请求头；票据、Host/Cookie 和会话作用域均不得进入厂商网络。
            const headers = new Headers({ "content-type": "application/json" });
            for (const name of ["anthropic-version", "anthropic-beta", "accept"]) {
              const value = req.headers[name];
              if (typeof value === "string") headers.set(name, value);
            }
            if (ticket.apiKeyRelay) {
              const keyId = req.headers[PROVIDER_API_RELAY_KEY_ID_HEADER];
              if (typeof keyId === "string") headers.set(PROVIDER_API_RELAY_KEY_ID_HEADER, keyId);
            }
            // 同一票据只授权一次物理 POST；长流仅延长归一反馈能力，不能成为重放入口。
            // 读取正文期间另一并发请求可能已经认领同一票据，提交前必须再次验证。
            if (
              ticket.used ||
              this.#tickets.get(token) !== ticket ||
              ticket.expires <= this.now()
            ) {
              res.writeHead(403);
              res.end();
              return;
            }
            ticket.used = true;
            ticket.active = true;
            if (ticket.apiKeyRelay) ticket.feedbackComplete = true;
            activeTicket = ticket;
            phase = "execute";
            const response = await this.execute(
              ticket,
              new Request(`https://oauth.invalid${path}`, {
                method: "POST",
                headers,
                body,
                signal: controller.signal,
              }),
            );
            phase = "response";
            responseStatus = response.status;
            const responseHeaders: Record<string, string> = {};
            for (const name of [
              "content-type",
              "retry-after",
              "retry-after-ms",
              "x-lcode-rate-limit-scope",
              "x-lcode-credit-exhausted",
              "x-lcode-quota-reset-at",
              "x-zcode-connection-id",
              "x-zcode-routing-strategy",
              "x-zcode-routing-reason",
            ]) {
              const value = response.headers.get(name);
              if (value) responseHeaders[name] = value;
            }
            res.writeHead(response.status, responseHeaders);
            // Worker 已返回真实 SSE，writeHead 仍会缓存 headers；立即发送才能避免首正文前被误判为无响应。
            if (response.headers.get("content-type")?.startsWith("text/event-stream"))
              res.flushHeaders();
            if (response.body) {
              const source = Readable.fromWeb(
                response.body as import("node:stream/web").ReadableStream,
              );
              // 上游流异常会先触发 source error 再由 pipeline 销毁 res；提前标记以区分真实断流与客户端主动取消。
              source.once("error", () => {
                if (!clientDisconnected && !this.#disposing) upstreamStreamErrored = true;
              });
              await pipeline(source, res);
            } else res.end();
          } catch (error) {
            // 用户点 Stop、发送新指令打断流或 Host 退出时，客户端会主动断开本地连接，
            // 触发 AbortError / ERR_STREAM_PREMATURE_CLOSE；这不属于传输故障，降级为 debug 避免污染 error 日志。
            if (!upstreamStreamErrored && (clientDisconnected || this.#disposing)) {
              logger.debug(undefined, "OAuth model transport cancelled", {
                channelId: ticket?.channelId,
                responseStatus,
                phase,
                reason: this.#disposing ? "transport-dispose" : "client-disconnect",
              });
              if (!res.destroyed && !res.writableEnded) res.destroy();
              return;
            }
            if (!res.headersSent) {
              if (error instanceof RoutingError) {
                res.writeHead(error.retryable ? 503 : 409, {
                  "content-type": "application/json",
                  "x-zcode-routing-reason": error.code,
                  ...(error.details.retryAt !== undefined
                    ? {
                        "retry-after": String(
                          Math.max(0, Math.ceil((error.details.retryAt - this.now()) / 1000)),
                        ),
                      }
                    : {}),
                });
                res.end(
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
                return;
              }
              // Worker 只传固定 schema 编译错误契约，跨线程后 prototype 已丢失，不能将终止错误降为可重试 502。
              const failure = error as {
                name?: unknown;
                code?: unknown;
                context?: { retryable?: unknown; retryDisposition?: unknown };
              } | null;
              const schemaFailure =
                failure?.name === "ToolSchemaCompatibilityError" &&
                failure.code === "invalid_model_request" &&
                failure.context?.retryable === false &&
                failure.context.retryDisposition === "terminal";
              if (schemaFailure) {
                rejectInvalidModelRequest(
                  res,
                  400,
                  "Tool schema is incompatible with this provider.",
                );
                return;
              }
              const diagnostic = reportTransportFailure(
                error,
                phase,
                ticket?.channelId,
                responseStatus,
                Boolean(ticket?.apiKeyRelay),
              );
              res.writeHead(502, {
                "content-type": "application/json",
                ...(ticket?.apiKeyRelay ? { [PROVIDER_API_RELAY_FAILURE_HEADER]: "1" } : {}),
              });
              res.end(
                JSON.stringify({
                  error: {
                    code: ticket?.apiKeyRelay
                      ? PROVIDER_API_RELAY_UNAVAILABLE
                      : "oauth_model_transport_exception",
                    message: ticket?.apiKeyRelay
                      ? "Desktop model connection unavailable."
                      : `OAuth model request failed (${phase}/${diagnostic.errorKind})`,
                    type: "provider_error",
                    diagnostic,
                  },
                }),
              );
            } else {
              // 首段 SSE 已交付后无法改写 HTTP 状态，仍需留下安全阶段事实，不能静默断流。
              reportTransportFailure(
                error,
                phase,
                ticket?.channelId,
                responseStatus,
                Boolean(ticket?.apiKeyRelay),
              );
              res.destroy();
            }
          } finally {
            if (activeTicket) {
              activeTicket.active = false;
              activeTicket.expires = this.now() + TICKET_TTL_MS;
            }
            this.#controllers.delete(controller);
          }
        })();
      });
      this.#server = server;
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") {
          reject(new Error("OAuth transport unavailable"));
          return;
        }
        server.unref();
        resolve(`http://127.0.0.1:${address.port}/v1`);
      });
    });
  }
  dispose(): void {
    this.#disposing = true;
    for (const controller of this.#controllers) controller.abort();
    this.#tickets.clear();
    this.#server?.closeAllConnections();
    this.#server?.close();
  }
}
