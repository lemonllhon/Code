import type { Logger, McpConnectOptions, McpServerConfig, McpServerStatus } from "@lcode/contracts";
import type { McpPoolCloseEntry } from "./pool-close.js";

export interface RevalidatableMcpPoolEntry extends McpPoolCloseEntry {
  connecting: Promise<McpServerStatus>;
  revalidating?: Promise<void>;
}

// 设置页的 mcpPort 是进程级的 `protocol-settings` lease，connectionKey 只由
// serverName + leaseId + config 组成，配置没变时每次 mcp/list 都命中同一个 entry 并直接返回
// 首次连接那个早已 resolve 的 promise——不重连、不探测、不打日志。HTTP/SSE MCP 被停掉又不会
// 派发 onclose，于是设置页永远显示"已连接并可用"，点多少次刷新都不变。
// 这里在显式要求 revalidate 时先确认连接仍然存活，已死则在同一个 entry 上原地重连
// （保持 entry 身份，其他共享该连接的 lease 不会被打断成 "not leased"）。
export async function revalidateMcpPoolEntry<Entry extends RevalidatableMcpPoolEntry>(
  entry: Entry,
  config: McpServerConfig,
  connectOptions: McpConnectOptions,
  logger: Logger | undefined,
  rememberCatalog: (entry: Entry) => Promise<void>,
): Promise<void> {
  if (entry.revalidating) {
    await entry.revalidating;
    return;
  }
  const run = (async () => {
    const connected = await entry.connecting.then(
      () => true,
      () => false,
    );
    const state = connected ? (await entry.adapter.status())[entry.serverName]?.status : undefined;
    // 进行中的握手（含 OAuth 待授权）和显式停用/待信任状态不打扰：
    // 重连会作废浏览器里已打开的授权 URL 和 PKCE/state。
    if (entry.closing || state === "connecting" || state === "disabled" || state === "untrusted") {
      return;
    }
    if (state === "connected" && !connectOptions.forceReconnect) {
      const alive = (await entry.adapter.pingServer?.(entry.serverName)) ?? true;
      if (alive) {
        logger?.debug("MCP pooled connection revalidated", {
          ...entry.connectionContext,
          event: "mcp.pool.connection.revalidated",
          mcpServerName: entry.serverName,
          status: "completed",
        });
        return;
      }
    }
    if (entry.closing) return;
    logger?.warn("MCP pooled connection is stale; reconnecting", {
      ...entry.connectionContext,
      event: "mcp.pool.connection.stale",
      mcpConnectionState: state ?? "unknown",
      mcpServerName: entry.serverName,
      status: "started",
    });
    entry.connecting = entry.adapter.connectServer(entry.serverName, config, connectOptions);
    // 失败由 status()/调用方 await entry.connecting 表达，这里不重复冒泡。
    await rememberCatalog(entry).catch(() => undefined);
    await entry.connecting.catch(() => undefined);
  })();
  entry.revalidating = run.finally(() => {
    entry.revalidating = undefined;
  });
  await entry.revalidating;
}
