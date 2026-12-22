import type { Worker } from "node:worker_threads";
import type { AuthDriverNetworkOptions } from "../driver.js";
import { CaBundleCache, normalizeConfiguredProxy } from "./network-helpers.js";
import type { SealProcessClient } from "./seal-client.js";

export async function runTestTunnelFetch(
  worker: Worker | undefined,
  upId: number,
  customFetch: typeof fetch,
  expanded: { url: string; method: string; headers: [string, string][]; body: Buffer },
  signal: AbortSignal,
  onDone: () => void,
): Promise<void> {
  try {
    const headersObj: Record<string, string> = {};
    for (const [k, v] of expanded.headers) headersObj[k] = v;
    const init: RequestInit = {
      method: expanded.method,
      headers: headersObj,
      redirect: "error",
      signal,
    };
    if (!/^GET|HEAD$/iu.test(expanded.method)) {
      init.body = expanded.body.toString("utf8");
    }
    const res = await customFetch(expanded.url, init);
    const outHeaders: [string, string][] = [];
    res.headers.forEach((v, k) => outHeaders.push([k, v]));
    worker?.postMessage({ t: "uhead", id: upId, status: res.status, headers: outHeaders });
    if (res.body) {
      const reader = res.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            worker?.postMessage({ t: "uchunk", id: upId, chunk: value });
          }
        }
      } finally {
        reader.releaseLock();
      }
    }
    onDone();
    worker?.postMessage({ t: "uend", id: upId });
  } catch (err) {
    onDone();
    const isAbort = signal.aborted || (err instanceof Error && err.name === "AbortError");
    worker?.postMessage({
      t: "uerr",
      id: upId,
      message: err instanceof Error ? err.message : String(err),
      name: isAbort ? "AbortError" : undefined,
    });
  }
}

export async function dispatchSealedUpstream(params: {
  upId: number;
  req: { u: string; m: string; h: Record<string, string>; b: Uint8Array };
  seal: SealProcessClient;
  getWorker: () => Worker | undefined;
  networkOptions?: AuthDriverNetworkOptions;
  customFetch?: typeof fetch;
  caCache: CaBundleCache;
  upstreamAborts: Map<number, () => void>;
}): Promise<void> {
  const { upId, req, seal, getWorker, networkOptions, customFetch, caCache, upstreamAborts } =
    params;

  let proxyUrl = "";
  let caPem: Uint8Array = new Uint8Array(0);
  if (!customFetch && networkOptions) {
    try {
      const net = await networkOptions.resolveNetwork();
      proxyUrl = normalizeConfiguredProxy(net);
      caPem = await caCache.resolve(net);
    } catch {
      // 尚未调用 startUpstream，不存在已写出的工具回执。只传递固定分类，不暴露代理或证书内容。
      getWorker()?.postMessage({
        t: "uerr",
        id: upId,
        message: "PRE_SEND: network configuration",
      });
      return;
    }
  }

  let tunnelCtl: AbortController | undefined;
  const cancelSeal = seal.startUpstream(
    {
      mode: customFetch ? 1 : 0,
      sealUrl: req.u,
      method: req.m,
      headers: req.h,
      body: req.b,
      proxyUrl,
      caPem,
    },
    {
      onHead: (status, headers) => {
        getWorker()?.postMessage({ t: "uhead", id: upId, status, headers });
      },
      onChunk: (chunk) => {
        getWorker()?.postMessage({ t: "uchunk", id: upId, chunk });
      },
      onEnd: () => {
        upstreamAborts.delete(upId);
        getWorker()?.postMessage({ t: "uend", id: upId });
      },
      onError: (message, isAbort) => {
        upstreamAborts.delete(upId);
        getWorker()?.postMessage({
          t: "uerr",
          id: upId,
          message,
          name: isAbort ? "AbortError" : undefined,
        });
      },
      onTunnel: customFetch
        ? (expanded) => {
            tunnelCtl = new AbortController();
            void runTestTunnelFetch(
              getWorker(),
              upId,
              customFetch,
              expanded,
              tunnelCtl.signal,
              () => {
                upstreamAborts.delete(upId);
              },
            );
          }
        : undefined,
    },
  );

  upstreamAborts.set(upId, () => {
    cancelSeal();
    tunnelCtl?.abort();
  });
}
