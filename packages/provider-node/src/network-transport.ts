import {
  createHostNetworkDispatcher as createDispatcher,
  isClosedNetworkDispatcherError,
  isNetworkDispatcherClosed,
} from "./network-dispatcher.js";
import { getCACertificates } from "node:tls";
import { fetch as undiciFetch, type Dispatcher } from "undici";
import { createNetworkRequestLease, waitForNetworkResult } from "./network-request-lifecycle.js";
import { NetworkCleanup } from "./network-cleanup.js";
import { NetworkDiagnostics } from "./network-diagnostics.js";
import { createNetworkRequest, readNetworkRequestBody } from "./network-request-body.js";
import { observeProviderNetworkPreparation } from "./network-observation.js";
import { resolveHostProxyForUrl } from "./network-proxy-route.js";
import { readWindowsSystemProxy, resolveWindowsSystemProxyForUrl } from "./windows-system-proxy.js";

export { resolveHostProxyForUrl } from "./network-proxy-route.js";

export interface HostApiNetworkOptions {
  http2?: "disabled" | "negotiate";
  httpProxy?: string;
  noProxy?: string;
  caCertPath?: string;
  /** 由明确的 Host owner 启用系统信任，不修改其他 transport 或全局 TLS。 */
  useSystemCa?: boolean;
  /** 未显式配置 httpProxy 时，在 Windows 上动态读取当前系统代理（带短 TTL 缓存）。 */
  useSystemProxy?: boolean;
  forceDirect?: boolean;
  /** CLI 既有 HTTP 目标走 forward proxy；Host 兼容入口默认保留 CONNECT。 */
  proxyTunnel?: boolean;
}

export interface HostApiNetworkTransport {
  fetch: typeof fetch;
  fetchWithDiagnostics(
    input: string,
    init: RequestInit,
    observe: (event: HostNetworkRouteDiagnostic) => void,
  ): Promise<Response>;
  readonly activeRequestCount: number;
  dispose(): void;
  disposeAndWait(): Promise<void>;
}

export interface HostNetworkRouteDiagnostic {
  stage: "settings" | "route";
  route?: "direct" | "proxy" | "invalid";
  noProxyMatched?: boolean;
  customCa?: boolean;
}

interface HostApiNetworkTransportDependencies {
  systemCaCertificates?: () => readonly string[];
  onIdle?: () => void;
  /** 终端 IO 注入仍经过策略解析/验证，不因 direct 而改走真实网络。 */
  fetch?: typeof globalThis.fetch;
  createDispatcher?: typeof createDispatcher;
  fetchWithDispatcher?: (
    input: string,
    init: Omit<RequestInit, "dispatcher"> & { dispatcher: Dispatcher; duplex?: "half" },
  ) => Promise<Response>;
}

export function createHostApiNetworkTransport(
  resolveOptions: () => Promise<HostApiNetworkOptions>,
  dependencies: HostApiNetworkTransportDependencies = {},
): HostApiNetworkTransport {
  // Host 是独立 Node 进程，Electron Session.setProxy 不会影响它的 globalThis.fetch；
  // 在 NodeApiClient 出口按请求注入 dispatcher，避免把 telemetry 等其它裸 fetch 全局改道。
  const dispatcherPromises = new Map<string, Promise<Dispatcher>>();
  const readyDispatchers = new Set<string>();
  const dispatcherRequests = new Map<string, number>();
  // Node Request 内部取消 controller 是弱引用；只保存 signal 会在长 SSE 的 GC 后丢失取消。
  const requests = new Map<
    AbortController,
    { request: Request; source: Parameters<typeof globalThis.fetch>[0] }
  >();
  let disposed = false;
  let generation = 0;
  let pendingDispatcherCreations = 0;
  let resolveDispatcherCreations: (() => void) | undefined;
  let dispatcherCreationsDone: Promise<void> | undefined;
  const cleanup = new NetworkCleanup();
  const diagnostics = new NetworkDiagnostics();
  let disposePromise: Promise<void> | undefined;
  let disposeMode: "close" | "destroy" | undefined;
  const dispatcherFactory = dependencies.createDispatcher ?? createDispatcher;
  const fetchWithDispatcher =
    dependencies.fetchWithDispatcher ??
    ((input, init) => {
      if (dependencies.fetch) {
        const { dispatcher: _dispatcher, ...requestInit } = init;
        return dependencies.fetch(new Request(input, requestInit));
      }
      return undiciFetch(input, init as never) as unknown as Promise<Response>;
    });

  const retireDispatcher = (pending: Promise<Dispatcher>, mode: "close" | "destroy") =>
    cleanup.retain(pending, async () => {
      const dispatcher = await pending.catch(() => undefined);
      if (dispatcher) await dispatcher[mode]();
    });
  const trimIdleDispatchers = () => {
    if (disposed) return;
    let idle = 0;
    for (const key of readyDispatchers) if (!dispatcherRequests.has(key)) idle++;
    for (const [key, pending] of dispatcherPromises) {
      if (idle <= 32) break;
      if (!readyDispatchers.has(key) || dispatcherRequests.has(key)) continue;
      dispatcherPromises.delete(key);
      readyDispatchers.delete(key);
      idle--;
      retireDispatcher(pending, "close");
    }
  };

  const fetch = async (
    input: Parameters<typeof globalThis.fetch>[0],
    init?: RequestInit,
    observe?: (event: HostNetworkRouteDiagnostic) => void,
  ): Promise<Response> => {
    if (disposed) {
      throw new DOMException("Host API network transport has been disposed", "AbortError");
    }
    const request = createNetworkRequest(input, init);
    request.signal.throwIfAborted();
    let leasedDispatcherKey: string | undefined;
    let activeDispatcherPromise: Promise<Dispatcher> | undefined;
    const lease = createNetworkRequestLease(
      request.signal,
      () => {
        requests.delete(lease.controller);
        diagnostics.finish();
        if (leasedDispatcherKey) {
          const remaining = (dispatcherRequests.get(leasedDispatcherKey) ?? 1) - 1;
          if (remaining) dispatcherRequests.set(leasedDispatcherKey, remaining);
          else dispatcherRequests.delete(leasedDispatcherKey);
        }
        trimIdleDispatchers();
        if (requests.size === 0) dependencies.onIdle?.();
      },
      (key, run) => cleanup.retain(key, run),
    );
    requests.set(lease.controller, { request, source: input });
    diagnostics.start();
    const observation = observeProviderNetworkPreparation();
    try {
      const requestGeneration = generation;
      observe?.({ stage: "settings" });
      const options = await waitForNetworkResult(resolveOptions(), lease.controller.signal);
      if (disposed || generation !== requestGeneration) {
        throw new DOMException("Host API network transport has been disposed", "AbortError");
      }
      const requestUrl = request.url;
      let route = resolveHostProxyForUrl(requestUrl, options);
      if (
        route.kind === "direct" &&
        !route.noProxyMatched &&
        !options.forceDirect &&
        !options.httpProxy?.trim() &&
        options.useSystemProxy === true &&
        process.platform === "win32"
      ) {
        const winProxy = await waitForNetworkResult(
          readWindowsSystemProxy(),
          lease.controller.signal,
        );
        const dynamicRoute = resolveWindowsSystemProxyForUrl(requestUrl, winProxy);
        if (dynamicRoute) route = dynamicRoute;
      }
      // 诊断必须来自实际派发使用的同一设置快照；仅暴露路由类别，避免泄露代理凭据和 CA 路径。
      observe?.({
        stage: "route",
        route: route.kind,
        noProxyMatched: route.kind === "direct" && Boolean(route.noProxyMatched),
        customCa: Boolean(options.caCertPath),
      });
      if (route.kind === "invalid") {
        throw new Error(route.reason);
      }
      // 直连也必须由当前 owner 持有 dispatcher；不能漏回全局 fetch 的连接/关闭路径。

      const dispatcherKey = `${route.kind}:${route.kind === "proxy" ? route.proxyUrl : "direct"}:${options.caCertPath ?? ""}:${options.proxyTunnel !== false}:${options.http2 ?? "disabled"}:${Boolean(options.useSystemCa)}`;
      leasedDispatcherKey = dispatcherKey;
      dispatcherRequests.set(dispatcherKey, (dispatcherRequests.get(dispatcherKey) ?? 0) + 1);
      const getOrCreateDispatcherPromise = () => {
        let current = dispatcherPromises.get(dispatcherKey);
        if (current) {
          dispatcherPromises.delete(dispatcherKey);
          dispatcherPromises.set(dispatcherKey, current);
          return current;
        }
        if (disposed) {
          throw new DOMException("Host API network transport has been disposed", "AbortError");
        }
        const dispatcherGeneration = generation;
        pendingDispatcherCreations += 1;
        const created = dispatcherFactory(
          route,
          options.caCertPath,
          options.proxyTunnel,
          options.http2,
          diagnostics.connection,
          options.useSystemCa
            ? (dependencies.systemCaCertificates?.() ?? getCACertificates("system"))
            : undefined,
        );
        dispatcherPromises.set(dispatcherKey, created);
        void created
          .then(() => {
            if (
              (disposed || generation !== dispatcherGeneration) &&
              dispatcherPromises.get(dispatcherKey) === created
            ) {
              dispatcherPromises.delete(dispatcherKey);
              retireDispatcher(created, disposeMode ?? "destroy");
            } else if (!disposed) {
              readyDispatchers.add(dispatcherKey);
              trimIdleDispatchers();
            }
          })
          .catch(() => {});
        const markDone = () => {
          pendingDispatcherCreations -= 1;
          if (pendingDispatcherCreations === 0) {
            resolveDispatcherCreations?.();
            resolveDispatcherCreations = undefined;
          }
        };
        void created.then(markDone, markDone);
        created.catch(() => {
          if (dispatcherPromises.get(dispatcherKey) === created) {
            dispatcherPromises.delete(dispatcherKey);
          }
        });
        return created;
      };
      let dispatcherPromise = getOrCreateDispatcherPromise();
      let dispatcher = await waitForNetworkResult(dispatcherPromise, lease.controller.signal);
      if (!disposed && generation === requestGeneration && isNetworkDispatcherClosed(dispatcher)) {
        // 已关闭/销毁的 Dispatcher 若留在缓存中会让后续请求永久命中 UND_ERR_CLOSED；原地淘汰并重建。
        if (dispatcherPromises.get(dispatcherKey) === dispatcherPromise) {
          dispatcherPromises.delete(dispatcherKey);
          readyDispatchers.delete(dispatcherKey);
        }
        retireDispatcher(dispatcherPromise, "destroy");
        dispatcherPromise = getOrCreateDispatcherPromise();
        dispatcher = await waitForNetworkResult(dispatcherPromise, lease.controller.signal);
      }
      activeDispatcherPromise = dispatcherPromise;
      if (disposed || generation !== requestGeneration) {
        throw new DOMException("Host API network transport has been disposed", "AbortError");
      }
      // Node 内置 fetch 的 Request 与独立 undici 包不是同一构造器；OAuth driver
      // 使用 Request 输入时必须投影公共字段，否则代理分支会把它当成 URL 文本。
      const body = await readNetworkRequestBody(request.body, lease.controller.signal, (key, run) =>
        cleanup.retain(key, run),
      );
      lease.controller.signal.throwIfAborted();
      // Buffer/Blob 会被 H2 backend 在 REFUSED_STREAM/GOAWAY 时自动重放，即使是 POST。
      // 使用公开的单次流 body 保留每次 physical attempt 的边界；重试仍由 Runner 准入。
      const singleUse = options.http2 === "negotiate" && !["GET", "HEAD"].includes(request.method);
      const wireBody = singleUse
        ? new ReadableStream<Uint8Array>({
            start(controller) {
              if (body) controller.enqueue(body);
              controller.close();
            },
          })
        : body;
      const dispatch = () =>
        fetchWithDispatcher(request.url, {
          ...init,
          method: request.method,
          headers: Object.fromEntries(request.headers),
          body: wireBody,
          ...(singleUse ? { duplex: "half" as const } : {}),
          signal: lease.controller.signal,
          redirect: request.redirect,
          dispatcher,
        });
      const pendingResponse = observation ? observation.dispatch(dispatch) : dispatch();
      cleanup.retain(pendingResponse, async () => {
        await pendingResponse.catch(() => {});
      });
      const response = await waitForNetworkResult(
        pendingResponse,
        lease.controller.signal,
        (late) => {
          if (late.body) cleanup.retain(late, () => late.body!.cancel());
        },
      );
      return lease.response(response);
    } catch (error) {
      if (
        !disposed &&
        leasedDispatcherKey &&
        activeDispatcherPromise &&
        isClosedNetworkDispatcherError(error) &&
        dispatcherPromises.get(leasedDispatcherKey) === activeDispatcherPromise
      ) {
        dispatcherPromises.delete(leasedDispatcherKey);
        readyDispatchers.delete(leasedDispatcherKey);
        retireDispatcher(activeDispatcherPromise, "destroy");
      }
      lease.controller.abort(error);
      lease.finish();
      throw error;
    }
  };

  const startDispose = (mode: "close" | "destroy"): Promise<void> => {
    if (disposePromise) return disposePromise;
    cleanup.retryFailed();
    diagnostics.phase("closing");
    disposed = true;
    generation += 1;
    disposeMode = mode;
    // 等待式退出同样必须先取消长 SSE；close() 本身会无限等待尚未结束的 body。
    for (const controller of requests.keys())
      controller.abort(
        new DOMException("Host API network transport has been disposed", "AbortError"),
      );
    // dispatcher 不能只被闭包缓存、没有 Host owner：窗口/远端 Host 重建后连接池和
    // keep-alive socket 仍可能存活。释放时对当前单飞 Promise 做快照，确保初始化中的 dispatcher
    // 也会在完成后被收口；同步退出 destroy，等待式退出 close。
    const pendingDispatchers = [...dispatcherPromises.values()];
    dispatcherPromises.clear();
    readyDispatchers.clear();
    if (pendingDispatcherCreations > 0) {
      dispatcherCreationsDone = new Promise<void>((resolve) => {
        resolveDispatcherCreations = resolve;
      });
    }
    disposePromise = (async () => {
      for (const pending of pendingDispatchers) retireDispatcher(pending, mode);
      await dispatcherCreationsDone;
      await cleanup.drain();
      diagnostics.phase("closed");
    })();
    // 失败保留原资源；下一次关闭只重试未完成的清理，不重新接受业务请求。
    void disposePromise.catch(() => {
      diagnostics.phase("failed");
      disposePromise = undefined;
    });
    return disposePromise;
  };

  return {
    fetch,
    fetchWithDiagnostics: fetch,
    get activeRequestCount() {
      return requests.size;
    },
    dispose() {
      void startDispose("destroy").catch(() => {});
    },
    disposeAndWait() {
      return startDispose("close");
    },
  };
}

/** WS 复用同一出口解析和 CA 实现；返回的独立 dispatcher 由调用者物理回收。 */
export async function createHostWebSocketDispatcher(
  target: string,
  options: HostApiNetworkOptions,
): Promise<Dispatcher> {
  const url = new URL(target);
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  const route = resolveHostProxyForUrl(url, options);
  if (route.kind === "invalid") throw new Error(route.reason);
  return createDispatcher(
    route,
    options.caCertPath,
    true,
    "disabled",
    undefined,
    options.useSystemCa ? getCACertificates("system") : undefined,
  );
}
