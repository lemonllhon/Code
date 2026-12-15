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
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      signal.removeEventListener("abort", onAbort);
    };
    const settleResolve = (value: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const settleReject = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onAbort = () => {
      try {
        signal.throwIfAborted();
        assertFresh(stage);
        settleReject(signal.reason);
      } catch (error) {
        settleReject(error);
      }
    };
    const scheduleDeadline = () => {
      if (settled) return;
      const left = remainingMs();
      // 根因：Node/libuv 的毫秒定时器使用整数毫秒 uv_now() 截断，可能比亚毫秒 performance.now()
      // 提前 <=1ms 唤醒；原实现使用一次性 AbortSignal.timeout，提前唤醒后 assertFresh 尚未到期，
      // 随即直接 reject(TimeoutError) 吞掉 OAuthTicketExpired（409 票据过期确认）。
      // 修复依据：唤醒时按同一单调时钟复核，若 remainingMs() 仍 > 0 则按剩余时间重排等待，
      // 仅在真正到期由 assertFresh 抛错（或无剩余期限兜底）时终止，并在结算时显式 clearTimeout。
      if (!(left > 0)) {
        try {
          signal.throwIfAborted();
          assertFresh(stage);
          settleReject(
            new DOMException("The operation was aborted due to timeout", "TimeoutError"),
          );
        } catch (error) {
          settleReject(error);
        }
        return;
      }
      timer = setTimeout(
        () => {
          timer = undefined;
          if (settled) return;
          try {
            signal.throwIfAborted();
            assertFresh(stage);
          } catch (error) {
            settleReject(error);
            return;
          }
          scheduleDeadline();
        },
        Math.max(1, Math.ceil(left)),
      );
      timer.unref?.();
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    scheduleDeadline();
    void Promise.resolve().then(ready).then(settleResolve, settleReject);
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
