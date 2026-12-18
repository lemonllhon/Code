import type { ChildProcess } from "node:child_process";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BashProcessOwner } from "../exec/bash-process-owner.js";
import { isRecord, LspError } from "./documents.js";
import { sectionSettings, type InstalledLspServer } from "./server.js";
import { getCachedVolumeCaseSensitive, normalizeDarwinAliasPath } from "./uri-key.js";

const MAX_HEADER_BYTES = 8192;
export const MAX_MESSAGE_BYTES = 16_000_000;
const JAVA_READY_WAIT_MS = 25_000;

export const protocolError = () =>
  new LspError("protocol_error", "Invalid language server protocol frame.");

// 字节边界可能落在 UTF-8 序列中间。只在完整帧到达后解码，限制头和正文各自的分配。
export class FrameReader {
  private header = Buffer.alloc(0);
  private body?: Buffer;
  private used = 0;

  push(chunk: Buffer, dispatch: (value: unknown) => void) {
    while (chunk.length) {
      if (!this.body) {
        const next = chunk.subarray(0, MAX_HEADER_BYTES - this.header.length);
        const buffer = Buffer.concat([this.header, next]);
        const at = buffer.indexOf("\r\n\r\n");
        if (at < 0) {
          if (buffer.length >= MAX_HEADER_BYTES) throw protocolError();
          this.header = buffer;
          return;
        }
        const lines = buffer.subarray(0, at).toString("latin1").split("\r\n");
        const fields = lines.filter((line) => /^content-length\s*:/i.test(line));
        const size = Number(/^content-length:\s*(\d+)\s*$/i.exec(fields[0] ?? "")?.[1]);
        if (
          fields.length !== 1 ||
          !Number.isSafeInteger(size) ||
          size <= 0 ||
          size > MAX_MESSAGE_BYTES
        )
          throw protocolError();
        chunk = chunk.subarray(at + 4 - this.header.length);
        this.header = Buffer.alloc(0);
        this.body = Buffer.allocUnsafe(size);
        this.used = 0;
      }
      const taken = chunk.copy(this.body, this.used);
      this.used += taken;
      chunk = chunk.subarray(taken);
      if (this.used === this.body.length) {
        const body = this.body;
        this.body = undefined;
        dispatch(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)));
      }
    }
  }
}

export function isJavaNonProjectDiagnostic(item: unknown): boolean {
  if (!isRecord(item)) return false;
  const message = typeof item.message === "string" ? item.message : "";
  if (/\bis a non-project file,\s*only syntax errors are reported\b/iu.test(message)) {
    return true;
  }
  const source = typeof item.source === "string" ? item.source : "";
  const code = item.code;
  return (
    source === "Java" && (code === "16" || code === 16) && /\bnon-project file\b/iu.test(message)
  );
}

/**
 * 根因：POSIX `owner.settle()` 会调用 `ps`，在 BusyBox/Alpine 不支持参数或高负载超时时会抛出异常，
 * 此前未捕获导致后续强杀进程组与 `cleanup()`（释放 JDT LS `.lcode.lock` 和临时目录）被跳过。
 * 修复依据：安全收敛 `owner.settle()` 异常，并对 POSIX detached 子进程优先按进程组 `-pid` 发送 SIGKILL。
 */
export async function waitClosedOrAbort(closed: Promise<void>, signal: AbortSignal): Promise<void> {
  await Promise.race([
    closed,
    new Promise<void>((resolve) =>
      signal.aborted
        ? resolve()
        : signal.addEventListener("abort", () => resolve(), { once: true }),
    ),
  ]);
}

export async function settleOwnerSafely(owner: BashProcessOwner): Promise<void> {
  try {
    await owner.settle();
  } catch (settleErr) {
    // BusyBox ps 参数不兼容或高负载超时时降级交由下方进程组强杀兜底。
    void settleErr;
  }
}

export function forceKillDetachedChild(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  if (process.platform !== "win32") {
    try {
      process.kill(-child.pid, "SIGKILL");
      return;
    } catch (groupKillErr) {
      // 进程组已退出或无独立组时继续对单 PID 补发 SIGKILL。
      void groupKillErr;
    }
  }
  try {
    child.kill("SIGKILL");
  } catch (pidKillErr) {
    // 子进程已退出时忽略 ESRCH。
    void pidKillErr;
  }
}

export function normalizeDocumentUriKey(uri: string, caseSensitive?: boolean): string {
  if (!uri.startsWith("file:")) return uri;
  try {
    const filePath = normalizeDarwinAliasPath(resolve(fileURLToPath(uri)));
    const sensitive = caseSensitive ?? getCachedVolumeCaseSensitive(filePath);
    return sensitive ? filePath : filePath.toLowerCase();
  } catch (uriErr) {
    // 非标准 file URI 退回原始字符串比对。
    void uriErr;
    return uri;
  }
}

export function isSameDocumentUri(
  uri: unknown,
  expected: string,
  caseSensitive?: boolean,
): boolean {
  if (typeof uri !== "string") return false;
  if (uri === expected) return true;
  try {
    const url = new URL(uri);
    if (url.protocol !== "file:" || url.search || url.hash) return false;
    const actualPath = normalizeDarwinAliasPath(resolve(fileURLToPath(url)));
    const expectedPath = normalizeDarwinAliasPath(resolve(fileURLToPath(expected)));
    const sensitive = caseSensitive ?? getCachedVolumeCaseSensitive(expectedPath);
    if (sensitive) return actualPath === expectedPath;
    return !relative(actualPath.toLowerCase(), expectedPath.toLowerCase());
  } catch (uriErr) {
    // 非法 URI 按不匹配处理。
    void uriErr;
    return false;
  }
}

export function buildClientRequestReply(
  method: string,
  id: number | string,
  params: unknown,
  workspaceFolders: ReadonlyArray<{ name: string; uri: string }>,
  settings: InstalledLspServer["settings"] | undefined,
): unknown {
  if (method === "workspace/workspaceFolders") return { id, result: workspaceFolders };
  if (method === "workspace/configuration" && isRecord(params) && Array.isArray(params.items)) {
    return {
      id,
      result: params.items.map((item) =>
        isRecord(item) ? sectionSettings(settings, item.section) : null,
      ),
    };
  }
  if (method === "workspace/applyEdit") return { id, result: { applied: false } };
  return { id, error: { code: -32601, message: "Unsupported client request" } };
}

export class JavaServerStatusTracker {
  private ready = false;
  private projectWarning = false;
  private onStatusChange?: () => void;
  private readonly nonProjectUris = new Set<string>();

  constructor(readonly enabled: boolean) {}

  handleStatusNotification(params: Record<string, unknown>) {
    if (!this.enabled) return;
    const type = params.type;
    const message = typeof params.message === "string" ? params.message : "";
    if (type === "ProjectStatus") {
      this.projectWarning = message !== "" && message !== "OK";
    } else if (type === "ServiceReady") {
      this.ready = true;
      this.onStatusChange?.();
    } else if (type === "Error") {
      this.projectWarning = true;
      this.ready = true;
      this.onStatusChange?.();
    }
  }

  recordPublishedDiagnostics(params: unknown) {
    if (!isRecord(params) || typeof params.uri !== "string" || !Array.isArray(params.diagnostics)) {
      return;
    }
    const key = normalizeDocumentUriKey(params.uri);
    if (params.diagnostics.some(isJavaNonProjectDiagnostic)) {
      this.nonProjectUris.add(key);
    } else {
      this.nonProjectUris.delete(key);
    }
  }

  isNonProjectUri(uri: string): boolean {
    return this.nonProjectUris.has(normalizeDocumentUriKey(uri));
  }

  notifyFailure() {
    this.onStatusChange?.();
  }

  async waitUntilReady(
    signal: AbortSignal,
    getFailure: () => LspError | undefined,
  ): Promise<() => boolean> {
    if (!this.enabled) return () => true;
    if (!this.ready && !getFailure()) {
      const waitSignal = AbortSignal.any([signal, AbortSignal.timeout(JAVA_READY_WAIT_MS)]);
      while (!this.ready && !getFailure()) {
        signal.throwIfAborted();
        if (waitSignal.aborted) break;
        const waiter = Promise.withResolvers<void>();
        this.onStatusChange = waiter.resolve;
        const abort = () => waiter.reject(waitSignal.reason);
        waitSignal.addEventListener("abort", abort, { once: true });
        try {
          await waiter.promise;
        } catch {
          signal.throwIfAborted();
          break;
        } finally {
          this.onStatusChange = undefined;
          waitSignal.removeEventListener("abort", abort);
        }
      }
    }
    signal.throwIfAborted();
    const failure = getFailure();
    if (failure) throw failure;
    return () => this.ready && !this.projectWarning;
  }
}
