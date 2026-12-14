import { createHash } from "node:crypto";
import type {
  McpCallToolOptions,
  McpCallToolRequest,
  McpConnectOptions,
  McpPort,
  McpServerConfig,
  McpServerStatus,
  McpToolDescriptor,
} from "@lcode/contracts";
import { DEFAULT_MCP_TIMEOUT_MS } from "./adapter-types.js";
import { connectionKey } from "./pool-identity.js";
import { createMcpDeadline, remainingMcpDeadlineMs, waitWithinMcpDeadline } from "./timeout.js";

const DEFAULT_CATALOG_MAX_AGE_MS = 5 * 60_000;
const CATALOG_LIMIT = 128;

interface CatalogConnection {
  adapter: McpPort;
  connecting: Promise<McpServerStatus>;
  revalidating?: Promise<void>;
  catalogKey?: string;
}

export function startupCatalogKey(
  config: McpServerConfig,
  connectOptions: McpConnectOptions,
  leaseId: string,
  serverName: string,
): string | undefined {
  if (config.enabled === false) return undefined;
  // 根因：默认可选 MCP 服务未显式写 startupReadiness="catalog" 时无法跨会话/空闲重连复用已验证工具目录，
  // 导致每次新会话或空闲断连后首轮都必须串行阻塞等待完整握手与 listTools。
  // 修复依据：非 required 且未强制声明 startupReadiness="connection" 的常规服务自动允许复用同身份已验证目录，
  // 实际调用工具时仍由 callMcpPoolTool 等待底层连接或重验完成。
  const allowsStartupCatalog =
    config.startupReadiness === "catalog" ||
    (!config.required && config.startupReadiness !== "connection" && !config.onDemandTools);
  if (!allowsStartupCatalog) return undefined;
  const identity = connectionKey({
    config,
    connectOptions,
    leaseId,
    serverName,
    forStartupCatalog: true,
  });
  return createHash("sha256").update(identity).digest("hex");
}

export function createMcpStartupCatalog(maxAgeMs = DEFAULT_CATALOG_MAX_AGE_MS) {
  const catalogs = new Map<string, { tools: McpToolDescriptor[]; expiresAt: number }>();
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let scheduledAt = Infinity;

  // 仅在读取时判断过期会让常驻空闲 Agent 一直持有完整 schema。整个池共用一个最近到期闹钟。
  function scheduleExpiry(expiresAt: number) {
    if (expiresAt >= scheduledAt) return;
    clearTimeout(expiryTimer);
    scheduledAt = expiresAt;
    expiryTimer = setTimeout(() => {
      expiryTimer = undefined;
      scheduledAt = Infinity;
      const now = Date.now();
      let next = Infinity;
      for (const [key, entry] of catalogs) {
        if (entry.expiresAt <= now) catalogs.delete(key);
        else next = Math.min(next, entry.expiresAt);
      }
      scheduleExpiry(next);
    }, Math.min(maxAgeMs, Math.max(0, expiresAt - Date.now())));
    expiryTimer.unref();
  }

  return {
    async remember(entry: CatalogConnection, isCurrent: () => boolean): Promise<void> {
      const key = entry.catalogKey;
      if (!key) return;
      const connecting = entry.connecting;
      if ((await connecting).status !== "connected") return;
      const expiresAt = Date.now() + maxAgeMs;
      const tools = await entry.adapter.listTools();
      if (!isCurrent() || entry.connecting !== connecting) return;
      if ((catalogs.get(key)?.expiresAt ?? 0) > expiresAt) return;
      catalogs.delete(key);
      catalogs.set(key, { tools, expiresAt });
      if (catalogs.size > CATALOG_LIMIT) {
        const oldest = catalogs.keys().next().value;
        if (oldest !== undefined) catalogs.delete(oldest);
      }
      scheduleExpiry(expiresAt);
    },
    read(key: string | undefined, options: McpConnectOptions): McpToolDescriptor[] | undefined {
      if (!key || !options.useStartupCatalog || options.revalidate) return undefined;
      const catalog = catalogs.get(key);
      return catalog && catalog.expiresAt > Date.now() ? catalog.tools : undefined;
    },
    clear() {
      clearTimeout(expiryTimer);
      expiryTimer = undefined;
      scheduledAt = Infinity;
      catalogs.clear();
    },
  };
}

export async function callMcpPoolTool(
  currentEntry: () => CatalogConnection,
  request: McpCallToolRequest,
  options: McpCallToolOptions | undefined,
  catalog: McpToolDescriptor[] | undefined,
  serverTimeoutMs: number | undefined,
) {
  const entry = currentEntry();
  const pending = entry.revalidating ?? (catalog ? entry.connecting : undefined);
  if (!pending) return await entry.adapter.callTool(request, options);
  const timeoutMs = options?.timeoutMs ?? serverTimeoutMs ?? DEFAULT_MCP_TIMEOUT_MS;
  const deadline = createMcpDeadline(timeoutMs);
  const message = `MCP tool ${request.serverName}/${request.toolName} timed out after ${timeoutMs}ms`;
  await waitWithinMcpDeadline<unknown>(pending, deadline, message, options?.signal);
  const expectedDescriptor = catalog?.find((tool) => tool.toolName === request.toolName);
  if (catalog && !expectedDescriptor) {
    throw new Error(
      `MCP tool is missing from the startup catalog: ${request.serverName}/${request.toolName}`,
    );
  }
  if (currentEntry() !== entry) {
    throw new Error(`MCP server changed while waiting for its connection: ${request.serverName}`);
  }
  options?.signal?.throwIfAborted();
  return await entry.adapter.callTool(request, {
    ...options,
    ...(expectedDescriptor ? { expectedDescriptor } : {}),
    timeoutMs: remainingMcpDeadlineMs(deadline, message),
  });
}
