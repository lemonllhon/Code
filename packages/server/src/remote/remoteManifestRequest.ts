import { setTimeout as sleep } from "node:timers/promises";
import type { RemoteAssetNetworkPort } from "./remoteAssetNetwork.js";
import { resolveRemoteAssetFetch } from "./remoteAssetNetwork.js";

export const DEFAULT_MANIFEST_REQUEST_TIMEOUT_MS = 30_000;
const MAX_MANIFEST_TOTAL_TIMEOUT_MS = 90_000;

function timeoutError(): Error {
  return new DOMException("Manifest request timeout", "TimeoutError");
}

// 除 fetch 外设置解析和响应体也可能挂起；同一个 deadline 必须覆盖全部阶段。
function withinDeadline<T>(
  pending: Promise<T>,
  signal: AbortSignal,
  late?: (value: T) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    pending
      .then((value) => {
        if (signal.aborted) late?.(value);
        else resolve(value);
      }, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

function errorCode(error: unknown): string {
  if (!error || typeof error !== "object") return "network-error";
  const value = error as { name?: string; code?: unknown; cause?: unknown };
  if (value.name === "TimeoutError") return "timeout";
  if (typeof value.code === "string" && /^[A-Z][A-Z0-9_]{1,60}$/.test(value.code))
    return value.code;
  return value.cause ? errorCode(value.cause) : "network-error";
}

function cancelBody(response: Response): void {
  void response.body?.cancel().catch(() => {});
}

async function readBody(response: Response, signal: AbortSignal): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let content = "";
  try {
    while (true) {
      const chunk = await withinDeadline(reader.read(), signal);
      if (chunk.done) return content + decoder.decode();
      content += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    // 超时的响应体可能仍在 read；取消 reader，不能仅让外层 Promise 返回而遗留半开的流。
    if (signal.aborted) void reader.cancel(signal.reason).catch(() => {});
    reader.releaseLock();
  }
}

export async function requestRemoteManifest<T>(options: {
  candidates: string[];
  requestTimeoutMs?: number;
  /** 测试可缩小整体预算；生产始终不超过 90 秒。 */
  totalTimeoutMs?: number;
  network?: RemoteAssetNetworkPort;
  read: (response: Response, sourceLabel: string) => Promise<T>;
  loggers: { log: (...args: unknown[]) => void; logWarn: (...args: unknown[]) => void };
}): Promise<{ manifest: T; url: string } | null> {
  const attemptTimeout = options.requestTimeoutMs ?? DEFAULT_MANIFEST_REQUEST_TIMEOUT_MS;
  if (!Number.isSafeInteger(attemptTimeout) || attemptTimeout <= 0) {
    throw new Error("[remote-assets] manifest request timeout must be a positive safe integer");
  }
  const totalTimeout = Math.min(
    options.totalTimeoutMs ?? MAX_MANIFEST_TOTAL_TIMEOUT_MS,
    MAX_MANIFEST_TOTAL_TIMEOUT_MS,
  );
  if (!Number.isSafeInteger(totalTimeout) || totalTimeout <= 0)
    throw new Error("Invalid manifest total timeout");
  const deadline = Date.now() + totalTimeout;
  const errors: string[] = [];
  for (const [index, url] of options.candidates.entries()) {
    const file = new URL(url).pathname.split("/").at(-1) ?? "manifest";
    const maxAttempts = options.network?.source === "bundled" ? 1 : 2;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining <= 0)
        throw new Error(`[remote-assets] manifest total timeout: ${errors.join("; ")}`);
      const started = Date.now();
      const budget = Math.min(attemptTimeout, remaining);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(timeoutError()), budget);
      const prefix = `[remote-assets] manifest ${file} candidate=${index + 1} attempt=${attempt}/${maxAttempts} budgetMs=${budget}`;
      let stage = "headers";
      let invalidRoute = false;
      let retry = false;
      let response: Response | undefined;
      options.loggers.log(`${prefix} stage=headers transport=${options.network?.source ?? "host"}`);
      try {
        const pending = options.network?.fetchWithDiagnostics
          ? options.network.fetchWithDiagnostics(url, { signal: controller.signal }, (event) => {
              stage = event.stage === "settings" ? "settings" : "headers";
              invalidRoute = event.route === "invalid";
              options.loggers.log(
                `${prefix} stage=${event.stage}${event.route ? ` route=${event.route} noProxy=${Boolean(event.noProxyMatched)} customCa=${Boolean(event.customCa)}` : ""}`,
              );
            })
          : resolveRemoteAssetFetch(options.network)(url, { signal: controller.signal });
        response = await withinDeadline(pending, controller.signal, cancelBody);
        options.loggers.log(
          `${prefix} stage=headers status=${response.status} elapsedMs=${Date.now() - started}`,
        );
        if (!response.ok) {
          cancelBody(response);
          if (response.status === 404) break;
          retry = [408, 429].includes(response.status) || response.status >= 500;
          errors.push(`${file} candidate=${index + 1} attempt=${attempt} HTTP ${response.status}`);
          options.loggers.logWarn(
            `${prefix} stage=headers reason=HTTP_${response.status} retry=${retry && attempt < maxAttempts}`,
          );
        } else {
          stage = "body";
          options.loggers.log(`${prefix} stage=body`);
          const content = await readBody(response, controller.signal);
          stage = "validate";
          options.loggers.log(`${prefix} stage=validate`);
          const manifest = await withinDeadline(
            options.read(new Response(content), file),
            controller.signal,
          );
          options.loggers.log(`${prefix} stage=complete elapsedMs=${Date.now() - started}`);
          return { manifest, url };
        }
      } catch (error) {
        // 校验错误不能通过重试/换源绕过版本或 SHA 约束；只重试网络阶段的瞬态故障。
        if (stage === "validate" || options.network?.source === "bundled") throw error;
        const code = controller.signal.aborted ? "timeout" : errorCode(error);
        const detail = `${file} candidate=${index + 1} attempt=${attempt} stage=${stage} reason=${code}`;
        errors.push(detail);
        options.loggers.logWarn(`[remote-assets] ${detail} elapsedMs=${Date.now() - started}`);
        retry =
          !invalidRoute &&
          (controller.signal.aborted || stage !== "settings") &&
          !/CERT|TLS|INVALID|ENOTFOUND/.test(code);
        controller.abort(error);
        if (response) cancelBody(response);
      } finally {
        clearTimeout(timer);
      }
      if (!retry || attempt === maxAttempts) break;
      // 退避包含在整体预算内；到期后不再派发下一次请求。
      await sleep(Math.min(250, Math.max(0, deadline - Date.now())));
    }
  }
  if (errors.length)
    throw new Error(`[remote-assets] failed to fetch manifest: ${errors.join("; ")}`);
  return null;
}
