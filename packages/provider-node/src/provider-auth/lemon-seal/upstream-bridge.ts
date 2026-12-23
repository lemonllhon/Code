import type { Worker } from "node:worker_threads";
import type { AuthDriverNetworkOptions } from "../driver.js";
import { CaBundleCache, normalizeConfiguredProxy } from "./network-helpers.js";
import type { SealProcessClient } from "./seal-client.js";

export async function runTestTunnelFetch(
  worker: Pick<Worker, "postMessage"> | undefined,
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
  seal: Pick<SealProcessClient, "startUpstream">;
  getWorker: () => Pick<Worker, "postMessage"> | undefined;
  networkOptions?: AuthDriverNetworkOptions;
  customFetch?: typeof fetch;
  caCache: CaBundleCache;
  upstreamAborts: Map<number, () => void>;
}): Promise<void> {
  const { upId, req, seal, getWorker, networkOptions, customFetch, caCache, upstreamAborts } =
    params;

  // 代理和证书读取期间也能收到取消。先登记同一个请求，每次恢复后核对归属，
  // 避免已取消的回执迟到派发，或同步错误回调清理后又被登记成在途。
  let cancelSeal: (() => void) | undefined;
  let tunnelCtl: AbortController | undefined;
  const current = () => upstreamAborts.get(upId) === cancel;
  const finish = () => current() && upstreamAborts.delete(upId);
  function cancel() {
    finish();
    cancelSeal?.();
    tunnelCtl?.abort();
  }
  upstreamAborts.set(upId, cancel);

  let proxyUrl = "";
  let caPem: Uint8Array = new Uint8Array(0);
  if (!customFetch && networkOptions) {
    try {
      const net = await networkOptions.resolveNetwork();
      if (!current()) return;
      proxyUrl = normalizeConfiguredProxy(net);
      caPem = await caCache.resolve(net);
      if (!current()) return;
    } catch {
      // 尚未调用 startUpstream，不存在已写出的工具回执。只传递固定分类，不暴露代理或证书内容。
      if (!finish()) return;
      getWorker()?.postMessage({
        t: "uerr",
        id: upId,
        message: "PRE_SEND: network configuration",
      });
      return;
    }
  }

  try {
    cancelSeal = seal.startUpstream(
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
          if (!current()) return;
          getWorker()?.postMessage({ t: "uhead", id: upId, status, headers });
        },
        onChunk: (chunk) => {
          if (!current()) return;
          getWorker()?.postMessage({ t: "uchunk", id: upId, chunk });
        },
        onEnd: () => {
          if (!finish()) return;
          getWorker()?.postMessage({ t: "uend", id: upId });
        },
        onError: (message, isAbort) => {
          if (!finish()) return;
          getWorker()?.postMessage({
            t: "uerr",
            id: upId,
            message,
            name: isAbort ? "AbortError" : undefined,
          });
        },
        onTunnel: customFetch
          ? (expanded) => {
              if (!current()) return;
              tunnelCtl = new AbortController();
              void runTestTunnelFetch(
                getWorker(),
                upId,
                customFetch,
                expanded,
                tunnelCtl.signal,
                finish,
              );
            }
          : undefined,
      },
    );
  } catch {
    // 已进入派发接口，无法证明写入未发生。只回传固定错误，不让配置或请求内容进入日志。
    if (finish())
      getWorker()?.postMessage({ t: "uerr", id: upId, message: "Upstream dispatch failed" });
  }
}
