import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { AuthWireProtocol } from "@lcode/provider-node";
import { RoutingError } from "@lcode/provider";
import {
  PROVIDER_ACCOUNT_RELAY_MAX_BODY_BYTES,
  PROVIDER_API_RELAY_KEY_ID_HEADER,
  PROVIDER_API_RELAY_FAILURE_HEADER,
  PROVIDER_API_RELAY_UNAVAILABLE,
  PROVIDER_OAUTH_TICKET_EXPIRY_HEADER,
  routingUsageSchema,
  type ProviderApiRelayTarget,
  type RoutingInvocation,
  type RoutingUsage,
} from "@lcode/shared";
import {
  logger,
  rejectInvalidModelRequest,
  reportTransportFailure,
  reportTicketExpiry,
  writeRoutingFailure,
} from "./providerAccountTransportDiagnostics.js";

const TICKET_CAPACITY = 4096,
  TICKET_TTL_MS = 5 * 60_000;

class OAuthTicketExpired extends RoutingError {
  constructor() {
    super("attempt-expired", { phase: "admission", dispatch: "unsent" });
  }
}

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
    private readonly execute: (
      ticket: Ticket,
      request: Request,
      assertTicketFresh: (stage: string) => void,
      remainingMs: () => number,
    ) => Promise<Response>,
    private readonly feedback?: (ticket: Ticket, usage: RoutingUsage) => void | Promise<void>,
    private readonly now: () => number = Date.now,
    private readonly monotonicNow: () => number = () => performance.now(),
    private readonly forwardOAuthTicketExpiry = false,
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
    const issuedAt = this.monotonicNow();
    for (const [key, ticket] of this.#tickets) {
      // 保留近期未派发的过期票据，允许 Host 对迟到请求返回有根据的 409。
      const grace = ticket.routingInvocation && !ticket.used ? TICKET_TTL_MS : 0;
      if (!ticket.active && ticket.expires + grace <= issuedAt) this.#tickets.delete(key);
    }
    if (this.#tickets.size >= TICKET_CAPACITY) {
      const terminal = [...this.#tickets].find(
        ([, ticket]) =>
          !ticket.active &&
          (ticket.expires <= issuedAt || (ticket.used && ticket.feedbackComplete)),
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
      expires: issuedAt + TICKET_TTL_MS,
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
              ((!ticket.routingInvocation || usageFeedback) &&
                !ticket.active &&
                ticket.expires <= this.monotonicNow()) ||
              (!usageFeedback && ticket.used) ||
              req.method !== "POST" ||
              (path !== expected && !usageFeedback)
            ) {
              res.writeHead(403);
              res.end();
              return;
            }
            const { expires, channelId } = ticket;
            const remainingMs = () => expires - this.monotonicNow();
            const assertTicketFresh = (stage: string) => {
              controller.signal.throwIfAborted();
              const remaining = remainingMs();
              if (remaining > 0) return;
              const elapsedMs = TICKET_TTL_MS - remaining;
              reportTicketExpiry(channelId, stage, elapsedMs, req.headers["x-request-id"]);
              throw new OAuthTicketExpired();
            };
            if (
              !usageFeedback &&
              ticket.routingInvocation &&
              ticket.expires <= this.monotonicNow()
            ) {
              // 未读取的正文仍需被排空，避免客户端把 409 当成连接错误。
              req.resume();
              assertTicketFresh("request-received");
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
              (!ticket.routingInvocation && ticket.expires <= this.monotonicNow())
            ) {
              res.writeHead(403);
              res.end();
              return;
            }
            if (ticket.routingInvocation) assertTicketFresh("request-accepted");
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
              assertTicketFresh,
              remainingMs,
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
            // 只有受信 SSH relay 可以转回另一 Host 的未派发确认。厂商驱动的输出没有该权限。
            if (
              this.forwardOAuthTicketExpiry &&
              !ticket.apiKeyRelay &&
              response.status === 409 &&
              response.headers.get(PROVIDER_OAUTH_TICKET_EXPIRY_HEADER) === "1"
            ) {
              responseHeaders[PROVIDER_OAUTH_TICKET_EXPIRY_HEADER] = "1";
              ticket.feedbackComplete = true;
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
                const expired = error instanceof OAuthTicketExpired;
                if (expired && activeTicket) activeTicket.feedbackComplete = true;
                writeRoutingFailure(res, error, this.now(), expired);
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
              activeTicket.expires = this.monotonicNow() + TICKET_TTL_MS;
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
