import type { Logger } from "@lcode/contracts";

const PRE_CONNECT_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "UND_ERR_CONNECT_TIMEOUT",
]);
const TLS_PRE_CONNECT_MESSAGE =
  "Client network socket disconnected before secure TLS connection was established";
const MAX_CAUSE_DEPTH = 8;

export function createMcpCallRecoveryFetch(
  fetch: typeof globalThis.fetch,
  options: { logger?: Logger; serverName: string },
): typeof globalThis.fetch {
  return async (input, init) => {
    if (!isToolCallPost(input, init)) return fetch(input, init);
    // 根因：TLS 建连前断开会让尚未发送的 tools/call 直接失败。只恢复可证明未发送的
    // HTTP 请求；禁止跟随重定向，避免先执行原 POST、再将重定向建连失败误判为零副作用。
    const request: RequestInit = { ...init, redirect: "error" };
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    try {
      return await fetch(input, request);
    } catch (error) {
      const code = preConnectFailureCode(error);
      if (!code || signal?.aborted) throw error;
      options.logger?.warn("MCP tool request reconnecting before dispatch", {
        event: "mcp.tool.transport.retry",
        mcpServerName: options.serverName,
        module: "adapters.mcp",
        code,
        phase: "before_connect",
        status: "started",
      });
      // 同一 signal 包含 SDK 剩余 deadline；无新 timer、无共享 transport/session 重置。
      // 第二次异常不再捕获，因此每个 HTTP 请求最多恢复一次。
      signal?.throwIfAborted();
      return fetch(input, request);
    }
  };
}

function isToolCallPost(input: Parameters<typeof fetch>[0], init?: RequestInit): boolean {
  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  if (method.toUpperCase() !== "POST" || typeof init?.body !== "string") return false;
  try {
    const value: unknown = JSON.parse(init.body);
    return (
      !!value &&
      typeof value === "object" &&
      "jsonrpc" in value &&
      value.jsonrpc === "2.0" &&
      "id" in value &&
      (typeof value.id === "number" || typeof value.id === "string") &&
      "method" in value &&
      value.method === "tools/call"
    );
  } catch {
    return false;
  }
}

function preConnectFailureCode(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  let current = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth++) {
    if (!current || typeof current !== "object" || seen.has(current)) return undefined;
    seen.add(current);
    // AggregateError 中可能混有已经发送后的失败，不能只挑一条“像建连失败”的原因。
    if ("errors" in current) return undefined;
    const code = "code" in current ? current.code : undefined;
    if (typeof code === "string" && PRE_CONNECT_CODES.has(code)) return code;
    if (
      code === "ECONNRESET" &&
      "message" in current &&
      current.message === TLS_PRE_CONNECT_MESSAGE
    )
      return code;
    current = "cause" in current ? current.cause : undefined;
  }
  return undefined;
}
