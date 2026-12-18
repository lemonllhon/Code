import { createHash } from "node:crypto";
import type { AuthDriverContext, AuthGrant } from "../driver.js";

export type Json = Record<string, unknown>;
export type Fetcher = typeof fetch;
export const record = (value: unknown): Json =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const number = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
export const digest = (value: string): string => createHash("sha256").update(value).digest("hex");

export function jwt(token: string): Json {
  try {
    return record(JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")));
  } catch {
    return {};
  }
}

export function expires(token: Json): number {
  return Date.now() + (number(token.expires_in) ?? 3600) * 1000;
}

export async function requireGrant(context: AuthDriverContext): Promise<AuthGrant> {
  context.signal?.throwIfAborted();
  const grant = await context.read();
  context.signal?.throwIfAborted();
  if (!grant) throw new Error("Provider account is signed out");
  return grant;
}

export function joinedSignal(...signals: (AbortSignal | undefined)[]): AbortSignal {
  return AbortSignal.any(signals.filter((signal): signal is AbortSignal => signal !== undefined));
}

/** 只保留允许的错误码，避免刷新失败把 token/身份或远端正文带到日志。 */
export class ProviderRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code = "",
  ) {
    super(`Provider request failed (HTTP ${status})`);
  }
}
async function errorCode(response: Response, signal?: AbortSignal): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const abort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    for (;;) {
      signal?.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 65_536) return "";
      chunks.push(part.value);
    }
    const raw = record(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    const nested = record(raw.error);
    const code =
      typeof raw.error === "string"
        ? raw.error
        : typeof nested.code === "string"
          ? nested.code
          : (nested.status ?? raw.code);
    return [
      "invalid_grant",
      "refresh_token_expired",
      "refresh_token_reused",
      "refresh_token_invalidated",
      "INVALID_ARGUMENT",
      "FAILED_PRECONDITION",
    ].includes(String(code))
      ? String(code)
      : "";
  } catch {
    signal?.throwIfAborted();
    return "";
  } finally {
    signal?.removeEventListener("abort", abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function json(fetcher: Fetcher, url: string, init: RequestInit = {}): Promise<Json> {
  init.signal?.throwIfAborted();
  const response = await fetcher(url, { ...init, redirect: "error" });
  // 自定义 fetch/响应解析也可能忽略 signal；跨 await 后不能发布取消后的令牌或目录。
  if (init.signal?.aborted) {
    try {
      await response.body?.cancel(init.signal.reason);
    } catch (error) {
      if (error !== init.signal.reason) throw error;
    }
    init.signal.throwIfAborted();
  }
  if (!response.ok) {
    // 授权响应可能包含 token 或邮箱，不把远端正文拼接到可见错误。
    throw new ProviderRequestError(
      response.status,
      await errorCode(response, init.signal ?? undefined),
    );
  }
  const payload: unknown = await response.json();
  init.signal?.throwIfAborted();
  return record(payload);
}

export async function postForm(
  fetcher: Fetcher,
  url: string,
  form: Record<string, string>,
  signal?: AbortSignal,
  headers?: RequestInit["headers"],
): Promise<Json> {
  const merged = new Headers(headers);
  merged.set("content-type", "application/x-www-form-urlencoded");
  merged.set("accept", "application/json");
  return json(fetcher, url, {
    method: "POST",
    headers: merged,
    body: new URLSearchParams(form),
    signal,
  });
}

export function checkEndpoint(request: Request, base: string, paths: readonly string[]): void {
  const url = new URL(request.url);
  const root = new URL(base);
  const suffix = url.pathname.slice(root.pathname.replace(/\/$/, "").length);
  if (
    url.origin !== root.origin ||
    !url.pathname.startsWith(root.pathname.replace(/\/$/, "") + "/") ||
    !paths.includes(suffix) ||
    url.username ||
    url.password
  ) {
    throw new Error("Provider endpoint is not allowed");
  }
}

export function importedGrant(raw: string): AuthGrant {
  let data: Json;
  try {
    data = record(JSON.parse(raw));
  } catch {
    throw new Error("Invalid credential JSON");
  }
  const tokens = record(data.tokens);
  const source = Object.keys(tokens).length ? tokens : data;
  const access = text(source.access) || text(source.access_token);
  const refresh = text(source.refresh) || text(source.refresh_token);
  if (!access || !refresh) throw new Error("The credential must contain access and refresh tokens");
  return {
    ...source,
    type: "oauth",
    access,
    refresh,
    expires:
      number(source.expires) ?? number(source.expiry_date) ?? (number(jwt(access).exp) ?? 0) * 1000,
    accountId: text(source.accountId) || text(source.account_id) || undefined,
  };
}

export async function wait(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error("Authorization cancelled"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

const MAX_SSE_EVENT_BYTES = 32 * 1024 * 1024;

/** 增量追踪 JSON 括号深度（跳过字符串内部与转义），线性时间判断多行 data: 事件是否完整。 */
class SseJsonCompletionTracker {
  private open = 0;
  private some = false;
  private inStr = false;
  private esc = false;
  private bad = false;

  feed(chunk: string): void {
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i]!;
      if (this.esc) {
        this.esc = false;
      } else if (this.inStr) {
        if (c === "\\") this.esc = true;
        else if (c === '"') this.inStr = false;
      } else if (c === '"') {
        this.inStr = true;
        this.some = true;
      } else if (c === "{" || c === "[") {
        this.open++;
        this.some = true;
      } else if (c === "}" || c === "]") {
        this.open--;
        this.some = true;
      } else if (c !== " " && c !== "\t" && c !== "\n" && c !== "\r") {
        this.some = true;
      }
    }
  }

  mayBeComplete(): boolean {
    return !this.bad && this.some && !this.inStr && this.open <= 0;
  }

  markInvalid(): void {
    this.bad = true;
  }

  reset(): void {
    this.open = 0;
    this.some = false;
    this.inStr = false;
    this.esc = false;
    this.bad = false;
  }
}

export async function* sseData(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<Json> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let lineBuf = "";
  let scanFrom = 0;
  let dataLines: string[] = [];
  let dataBytes = 0;
  let oversized = false;
  const tracker = new SseJsonCompletionTracker();

  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", cancel, { once: true });

  const flushEvent = (): Json | undefined => {
    const skip = oversized || dataLines.length === 0;
    const payload = skip ? "" : dataLines.join("\n").trim();
    dataLines = [];
    dataBytes = 0;
    oversized = false;
    tracker.reset();
    if (!payload || payload === "[DONE]") return undefined;
    return record(JSON.parse(payload));
  };

  const processLine = (rawLine: string): Json | undefined => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "") return flushEvent();
    if (!line.startsWith("data:")) return undefined;
    const rest = line.slice(5).trimStart();
    if (oversized) return undefined;
    if (dataBytes + rest.length + 1 > MAX_SSE_EVENT_BYTES) {
      oversized = true;
      dataLines = [];
      dataBytes = 0;
      tracker.reset();
      return undefined;
    }
    const isFirst = dataLines.length === 0;
    dataLines.push(rest);
    dataBytes += rest.length + 1;
    tracker.feed(rest);
    if (rest === "[DONE]" && isFirst) {
      dataLines = [];
      dataBytes = 0;
      tracker.reset();
      return undefined;
    }
    // 兼容不带空行分隔的多行 JSON 中继：仅在括号深度归零时才解析，避免 O(N^2) 重复校验。
    if (tracker.mayBeComplete()) {
      const payload = (isFirst ? rest : dataLines.join("\n")).trim();
      try {
        const parsed = record(JSON.parse(payload));
        dataLines = [];
        dataBytes = 0;
        tracker.reset();
        return parsed;
      } catch {
        tracker.markInvalid();
      }
    }
    return undefined;
  };

  try {
    while (true) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      const piece = done ? decoder.decode() : decoder.decode(value, { stream: true });
      if (piece) {
        const prevLen = lineBuf.length;
        lineBuf += piece;
        scanFrom = prevLen;
      }
      let nl: number;
      while ((nl = lineBuf.indexOf("\n", scanFrom)) >= 0) {
        const line = lineBuf.slice(0, nl);
        lineBuf = lineBuf.slice(nl + 1);
        scanFrom = 0;
        const parsed = processLine(line);
        if (parsed) yield parsed;
      }
      if (lineBuf.length > MAX_SSE_EVENT_BYTES) {
        lineBuf = "";
        scanFrom = 0;
        oversized = true;
      }
      if (done) {
        if (lineBuf) {
          const parsed = processLine(lineBuf);
          if (parsed) yield parsed;
        }
        const trailing = flushEvent();
        if (trailing) yield trailing;
        break;
      }
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
