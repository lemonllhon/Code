import { AsyncLocalStorage } from "node:async_hooks";
import { WebSocket } from "undici";
import { createHostWebSocketDispatcher } from "../../network-transport.ts";

const suffixes = [
  "amazonaws.com",
  "aws.amazon.com",
  "quick.aws.com",
  "quicksuite.aws.com",
  "awsapps.com",
  "plato.ai.aws.dev",
];
export function assertAwsQuickUrl(value, websocket = false) {
  const url = new URL(value);
  if (
    url.protocol !== (websocket ? "wss:" : "https:") ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    !suffixes.some((suffix) => url.hostname === suffix || url.hostname.endsWith("." + suffix))
  )
    throw new Error("Amazon Quick endpoint is not a supported AWS endpoint");
  return url;
}

export function quickFetch(input, signal) {
  return async (url, init = {}) => {
    assertAwsQuickUrl(url);
    const signals = [signal, input.operationSignal?.(), init.signal].filter(Boolean);
    const response = await fetch(url, {
      ...init,
      redirect: "error",
      ...(signals.length ? { signal: AbortSignal.any(signals) } : {}),
    });
    // 认证和控制面读取有界，错误体不能绕过原网络 owner 无限驻留。
    const reader = response.body?.getReader();
    if (!reader) return response;
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 2 * 1024 * 1024) throw new Error("Amazon Quick response exceeds limit");
        chunks.push(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
    return new Response([204, 205, 304].includes(response.status) ? null : Buffer.concat(chunks), {
      status: response.status,
      headers: response.headers,
    });
  };
}

export function createQuickNetworking(input) {
  const scope = new AsyncLocalStorage();
  globalThis.__lcodeAwsQuickClaim = () => {
    const operation = scope.getStore();
    if (!operation || operation.sent) throw new Error("Amazon Quick single attempt exhausted");
    operation.sent = true;
    input.claimModelAttempt?.();
  };
  globalThis.__lcodeAwsQuickWebSocket = async (value) => {
    const operation = scope.getStore();
    if (!operation) throw new Error("Amazon Quick transport scope is missing");
    const url = assertAwsQuickUrl(value, true);
    if (input.awsQuickFixtureOrigin) {
      const fixture = new URL(input.awsQuickFixtureOrigin);
      url.protocol = fixture.protocol === "https:" ? "wss:" : "ws:";
      url.host = fixture.host;
    }
    operation.signal.throwIfAborted();
    const dispatcher = await createHostWebSocketDispatcher(
      url.href,
      input.operationNetwork?.() ?? {},
    );
    operation.dispatchers.add(dispatcher);
    if (operation.closed || operation.signal.aborted) {
      await dispatcher.destroy();
      operation.signal.throwIfAborted();
      throw new Error("Amazon Quick transport closed");
    }
    const ws = new WebSocket(url, { dispatcher });
    const closed = new Promise((resolve) => ws.addEventListener("close", resolve, { once: true }));
    operation.sockets.set(ws, closed);
    const abort = () => {
      void dispatcher.destroy().catch(() => {});
    };
    operation.signal.addEventListener("abort", abort, { once: true });
    ws.addEventListener("close", () => operation.signal.removeEventListener("abort", abort), {
      once: true,
    });
    if (operation.signal.aborted) abort();
    return ws;
  };
  return {
    run: (operation, work) => scope.run(operation, work),
    begin(signal) {
      const controller = new AbortController();
      let closing;
      const operation = {
        signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
        sent: false,
        closed: false,
        sockets: new Map(),
        dispatchers: new Set(),
        close() {
          if (closing) return closing;
          operation.closed = true;
          controller.abort();
          closing = (async () => {
            for (const ws of operation.sockets.keys())
              try {
                ws.close();
              } catch {}
            await Promise.all([...operation.dispatchers].map((d) => d.destroy()));
            await Promise.all(operation.sockets.values());
          })();
          return closing;
        },
      };
      return operation;
    },
  };
}
