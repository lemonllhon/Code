import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { IFileService } from "@lcode/services";
import { getMediaPreviewFormat } from "@lcode/shared";

type DrainWaitResult = "drain" | "closed";

export function waitForDrainOrDisconnect(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<DrainWaitResult> {
  // 只等待 drain 时，客户端在背压期间 close 不会结算 Promise，最终无法释放 Host 全局槽位。
  const isClosed = () => request.aborted || response.destroyed || response.writableEnded;
  if (isClosed()) return Promise.resolve("closed");

  return new Promise((resolve) => {
    let settled = false;
    const cleanup = () => {
      request.removeListener("aborted", onAborted);
      response.removeListener("close", onClose);
      response.removeListener("drain", onDrain);
      response.removeListener("error", onError);
    };
    const settle = (result: DrainWaitResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const onAborted = () => settle("closed");
    const onClose = () => settle("closed");
    const onDrain = () => settle("drain");
    const onError = () => settle("closed");

    request.once("aborted", onAborted);
    response.once("close", onClose);
    response.once("drain", onDrain);
    response.once("error", onError);
    if (isClosed()) settle("closed");
  });
}

export function isPathWithinWorkspace(path: string, workspacePath: string): boolean {
  const normalize = (value: string) => {
    const normalized = value.replaceAll("\\", "/").replace(/\/+/gu, "/");
    return normalized.length > 1 ? normalized.replace(/\/$/u, "") : normalized;
  };
  const candidate = normalize(path);
  const root = normalize(workspacePath);
  if (root === "/") return candidate.startsWith("/");
  return candidate === root || candidate.startsWith(`${root}/`);
}

export function parseRange(
  value: string | undefined,
  size: number,
): { start: number; end: number } | undefined | "invalid" {
  if (!value) return undefined;
  if (!value.startsWith("bytes=") || value.slice("bytes=".length).includes(",")) {
    return "invalid";
  }
  const [startValue, endValue] = value.slice("bytes=".length).split("-", 2);
  if (!startValue && !endValue) return "invalid";
  if (size === 0) return "invalid";
  if (!startValue) {
    const suffixLength = Number(endValue);
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) return "invalid";
    return { start: Math.max(0, size - suffixLength), end: size - 1 };
  }
  const start = Number(startValue);
  const end = endValue ? Number(endValue) : size - 1;
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start >= size ||
    end < start
  ) {
    return "invalid";
  }
  return { start, end: Math.min(end, size - 1) };
}

export function writeError(response: ServerResponse, message: string, statusCode: number): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(statusCode, { "Content-Type": "text/plain; charset=utf-8" });
  response.end(message);
}

export async function listen(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.removeListener("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ host: "127.0.0.1", port: 0 });
  });
}

export interface MediaRequestSlot {
  release(): void;
}

export function tryAcquireMediaRequestSlot(
  lease: { activeRequests: number },
  maxConcurrentRequests: number,
  requestLimiter: { tryAcquire(): boolean; release(): void } | undefined,
  onBusy: (owner: "lease" | "host") => void,
): MediaRequestSlot | null {
  // 并发检查与递增之间一旦出现远端 await，多请求会同时越过 per-lease 上限。
  if (lease.activeRequests >= maxConcurrentRequests) {
    onBusy("lease");
    return null;
  }
  lease.activeRequests += 1;
  if (requestLimiter && !requestLimiter.tryAcquire()) {
    lease.activeRequests -= 1;
    onBusy("host");
    return null;
  }
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      lease.activeRequests = Math.max(0, lease.activeRequests - 1);
      requestLimiter?.release();
    },
  };
}

export function buildLoopbackMediaUrl(server: Server, routePrefix: string, token: string): string {
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Remote media preview proxy is not listening");
  }
  return `http://127.0.0.1:${address.port}${routePrefix}${token}`;
}

export async function resolveRemoteMediaPreviewPath(
  fileService: IFileService,
  workspacePath: string,
  maxFileBytes: number,
  path: string,
): Promise<{ path: string; mediaType: string; size: number }> {
  const resolvedPath = await fileService.resolvePath({ path });
  if (!isPathWithinWorkspace(resolvedPath, workspacePath)) {
    throw new Error("Media preview path is outside remote workspace");
  }
  const format = getMediaPreviewFormat(resolvedPath);
  if (!format) {
    throw new Error(`Unsupported media preview format: ${path}`);
  }
  const fileStat = await fileService.stat({ path: resolvedPath });
  if (fileStat.type !== "file" || typeof fileStat.size !== "number") {
    throw new Error(`Path is not a media file: ${path}`);
  }
  if (fileStat.size > maxFileBytes) {
    throw new Error(`Media file is too large for remote preview: ${path}`);
  }
  return { path: resolvedPath, mediaType: format.mediaType, size: fileStat.size };
}
