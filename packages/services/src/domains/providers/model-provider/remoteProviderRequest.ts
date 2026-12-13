import { randomUUID } from "node:crypto";
import { RoutingError } from "@lcode/provider";
import {
  providerAccountRelayChunkSchema,
  providerAccountRelayHeadSchema,
  PROVIDER_API_RELAY_KEY_ID_HEADER,
  PROVIDER_OAUTH_TICKET_EXPIRY_HEADER,
  PROVIDER_OAUTH_TICKET_EXPIRY_RELAY_CAPABILITY,
  PROVIDER_ROUTING_FAILOVER_HEADER,
  PROVIDER_ROUTING_FAILOVER_RELAY_CAPABILITY,
} from "@lcode/shared";
import type { ProviderAccountRelayService } from "./providerAccountRelay.js";
import type { ProviderAccountTransport } from "./providerAccountTransport.js";
import { stripCrossHostRoutingClock } from "./providerAccountRelayRouting.js";

type Ticket = Parameters<ConstructorParameters<typeof ProviderAccountTransport>[0]>[0];
type AssertTicketFresh = (stage: string) => void;

export async function waitForTicketRelay<T>(
  ready: () => Promise<T>,
  signal: AbortSignal,
  assertFresh: AssertTicketFresh,
  remainingMs: () => number,
  stage = "relay-wait",
): Promise<T> {
  assertFresh(stage);
  const deadline = AbortSignal.timeout(Math.max(1, Math.ceil(remainingMs())));
  const waiting = AbortSignal.any([signal, deadline]);
  return new Promise((resolve, reject) => {
    const abort = () => {
      try {
        signal.throwIfAborted();
        assertFresh(stage);
        reject(waiting.reason);
      } catch (error) {
        reject(error);
      }
    };
    waiting.addEventListener("abort", abort, { once: true });
    if (waiting.aborted) {
      abort();
      return;
    }
    void Promise.resolve()
      .then(ready)
      .then(resolve, reject)
      .finally(() => waiting.removeEventListener("abort", abort));
  });
}

export async function openRemoteProviderRequest(input: {
  ticket: Ticket;
  request: Request;
  relay: ProviderAccountRelayService;
  assertTicketFresh: AssertTicketFresh;
  remainingMs: () => number;
  isCurrent(): boolean;
  wireChannelId(): Promise<string>;
  capabilities(): Promise<readonly string[]>;
}): Promise<{ requestId: string; response: Response; confirmUsage: boolean }> {
  const { ticket, request, relay, assertTicketFresh } = input;
  const routingInvocation = stripCrossHostRoutingClock(ticket.routingInvocation);
  const requestId = randomUUID();
  const cancel = () => {
    void relay.cancel(requestId).catch(() => {});
  };
  const cleanup = () => request.signal.removeEventListener("abort", cancel);
  request.signal.throwIfAborted();
  request.signal.addEventListener("abort", cancel, { once: true });
  let opening = false;
  try {
    const body = Buffer.from(await request.arrayBuffer()).toString("base64");
    request.signal.throwIfAborted();
    const headers: Record<string, string> = {};
    for (const name of ["anthropic-version", "anthropic-beta", "accept"]) {
      const value = request.headers.get(name);
      if (value) headers[name] = value;
    }
    const wireChannel = async () => {
      const capabilities = await input.capabilities();
      return {
        channelId: await input.wireChannelId(),
        sendsExpiryProof: capabilities.includes(PROVIDER_OAUTH_TICKET_EXPIRY_RELAY_CAPABILITY),
        sendsRoutingFailover: capabilities.includes(PROVIDER_ROUTING_FAILOVER_RELAY_CAPABILITY),
      };
    };
    const { channelId, sendsExpiryProof, sendsRoutingFailover } = ticket.apiKeyRelay
      ? { channelId: ticket.channelId, sendsExpiryProof: false, sendsRoutingFailover: false }
      : await waitForTicketRelay(
          wireChannel,
          request.signal,
          assertTicketFresh,
          input.remainingMs,
          "relay-open",
        );
    // 重连、名称和能力查询都可能消耗剩余期限。用原票据时钟复核，之后才允许调用 open。
    request.signal.throwIfAborted();
    if (!ticket.apiKeyRelay) assertTicketFresh("relay-open");
    if (!input.isCurrent()) throw new RoutingError("owner-stale");
    opening = true;
    const head = providerAccountRelayHeadSchema.parse(
      await relay.open({
        requestId,
        channelId,
        modelId: ticket.modelId,
        protocol: ticket.protocol,
        ...(ticket.sessionId ? { sessionId: ticket.sessionId } : {}),
        ...(routingInvocation ? { routingInvocation } : {}),
        ...(sendsExpiryProof ? { oauthTicketExpiryProof: true } : {}),
        ...(sendsRoutingFailover ? { routingFailoverHint: true } : {}),
        ...(ticket.apiKeyRelay
          ? {
              apiKeyRelay: {
                endpointKey: ticket.apiKeyRelay.target.endpointKey,
                legacyProxyKey: ticket.apiKeyRelay.target.legacyProxyKey,
                keyId: request.headers.get(PROVIDER_API_RELAY_KEY_ID_HEADER) ?? undefined,
              },
            }
          : {}),
        body,
        headers,
      }),
    );
    if (!sendsExpiryProof) delete head.headers[PROVIDER_OAUTH_TICKET_EXPIRY_HEADER];
    if (!sendsRoutingFailover) delete head.headers[PROVIDER_ROUTING_FAILOVER_HEADER];
    const confirmUsage = Boolean(head.headers["x-zcode-routing-strategy"]);
    request.signal.throwIfAborted();
    if ([204, 205, 304].includes(head.status)) {
      cleanup();
      await relay.cancel(requestId);
      return { requestId, response: new Response(null, head), confirmUsage };
    }
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const chunk = providerAccountRelayChunkSchema.parse(await relay.read(requestId));
          request.signal.throwIfAborted();
          if (chunk.done) {
            cleanup();
            controller.close();
          } else controller.enqueue(Buffer.from(chunk.data, "base64"));
        } catch {
          cleanup();
          cancel();
          controller.error(new Error("OAuth relay response unavailable"));
        }
      },
      cancel() {
        cleanup();
        cancel();
      },
    });
    return { requestId, response: new Response(stream, head), confirmUsage };
  } catch (error) {
    cleanup();
    if (opening) cancel();
    request.signal.throwIfAborted();
    if (!opening && error instanceof RoutingError) throw error;
    // open 已交给另一进程，丢失应答无法判断原 Host 是否调用了厂商。
    if (opening && !ticket.apiKeyRelay)
      throw new RoutingError("dispatch-uncertain", {
        phase: "dispatch",
        dispatch: "uncertain",
      });
    throw new Error("OAuth relay model request failed");
  }
}
