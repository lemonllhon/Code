import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord, LspError } from "./documents.js";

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

function normalizeDocumentUriKey(uri: string): string {
  if (!uri.startsWith("file:")) return uri;
  try {
    const filePath = fileURLToPath(uri);
    return process.platform === "win32" ? filePath.toLowerCase() : filePath;
  } catch {
    return uri;
  }
}

export function isSameDocumentUri(uri: unknown, expected: string): boolean {
  if (typeof uri !== "string") return false;
  if (uri === expected) return true;
  try {
    const url = new URL(uri);
    return !url.search && !url.hash && !relative(fileURLToPath(url), fileURLToPath(expected));
  } catch {
    return false;
  }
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
