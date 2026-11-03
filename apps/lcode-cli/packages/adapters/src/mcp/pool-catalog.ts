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

const CATALOG_MAX_AGE_MS = 5 * 60_000;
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
  if (config.enabled === false || config.startupReadiness !== "catalog") return undefined;
  const identity = connectionKey({
    config,
    connectOptions,
    leaseId,
    serverName,
    forStartupCatalog: true,
  });
  return createHash("sha256").update(identity).digest("hex");
}

export function createMcpStartupCatalog() {
  const catalogs = new Map<string, { tools: McpToolDescriptor[]; expiresAt: number }>();
  return {
    async remember(entry: CatalogConnection, isCurrent: () => boolean): Promise<void> {
      const key = entry.catalogKey;
      if (!key) return;
      const connecting = entry.connecting;
      if ((await connecting).status !== "connected") return;
      const expiresAt = Date.now() + CATALOG_MAX_AGE_MS;
      const tools = await entry.adapter.listTools();
      if (!isCurrent() || entry.connecting !== connecting) return;
      if ((catalogs.get(key)?.expiresAt ?? 0) > expiresAt) return;
      catalogs.delete(key);
      catalogs.set(key, { tools, expiresAt });
      if (catalogs.size > CATALOG_LIMIT) {
        const oldest = catalogs.keys().next().value;
        if (oldest !== undefined) catalogs.delete(oldest);
      }
    },
    read(key: string | undefined, options: McpConnectOptions): McpToolDescriptor[] | undefined {
      if (!key || !options.useStartupCatalog || options.revalidate) return undefined;
      const catalog = catalogs.get(key);
      return catalog && catalog.expiresAt > Date.now() ? catalog.tools : undefined;
    },
    clear: () => catalogs.clear(),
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
