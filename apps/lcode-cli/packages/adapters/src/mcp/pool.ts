import {
  connectionKey,
  createConnectionContext,
  type McpConnectionContext,
} from "./pool-identity.js";
export type { McpConnectionContext } from "./pool-identity.js";
import type {
  Logger,
  McpCallToolOptions,
  McpCallToolRequest,
  McpConnectOptions,
  McpConnectionSnapshot,
  McpPort,
  McpServerConfig,
  McpServerStatus,
  McpToolCallResult,
  McpToolDescriptor,
} from "@lcode/contracts";
import { revalidateMcpPoolEntry, type RevalidatableMcpPoolEntry } from "./pool-revalidation.js";
import type { McpTelemetryTracker } from "./telemetry.js";
import { populateDisabledMcpStatuses, summarizeMcpPoolStartup } from "./pool-startup.js";
import { callMcpPoolTool, createMcpStartupCatalog, startupCatalogKey } from "./pool-catalog.js";
import { closeMcpPoolEntry, scheduleMcpPoolEntryClose } from "./pool-close.js";

const DEFAULT_IDLE_GRACE_MS = 15 * 60_000;

interface CreateMcpAdapterForPoolInput {
  connectionContext: McpConnectionContext;
  config: McpServerConfig;
  serverName: string;
  workingDirectory?: string;
}

export interface McpConnectionPoolOptions {
  createAdapter(input: CreateMcpAdapterForPoolInput): McpPort;
  idleGraceMs?: number;
  logger?: Logger;
  telemetry?: McpTelemetryTracker;
}

export interface McpConnectionPool {
  acquireLease(options?: { leaseId?: string; sessionId?: string }): McpPort;
  close(): Promise<void>;
  stats(): { activeConnections: number; pendingCloseConnections: number };
}

interface PoolEntry extends RevalidatableMcpPoolEntry {
  catalogKey?: string;
}

export function createMcpConnectionPool(options: McpConnectionPoolOptions): McpConnectionPool {
  const entries = new Map<string, PoolEntry>();
  const catalogs = createMcpStartupCatalog(30 * 60_000);
  const idleGraceMs = options.idleGraceMs ?? DEFAULT_IDLE_GRACE_MS;
  const logger = options.logger?.child({ module: "adapters.mcp.pool" });
  let closed = false;
  let leaseSequence = 0;

  const rememberCatalog = (entry: PoolEntry) =>
    catalogs.remember(entry, () => !closed && entries.get(entry.key) === entry);

  const closeEntry = (entry: PoolEntry): Promise<void> =>
    closeMcpPoolEntry(
      {
        entries,
        idleGraceMs,
        logger,
        telemetry: options.telemetry,
      },
      entry,
    );

  const scheduleClose = (entry: PoolEntry): void =>
    scheduleMcpPoolEntryClose(
      {
        entries,
        idleGraceMs,
        logger,
        telemetry: options.telemetry,
      },
      entry,
    );

  const acquireLease = (leaseOptions: { leaseId?: string; sessionId?: string } = {}): McpPort => {
    if (closed) throw new Error("MCP connection pool is closed");
    const leaseId = `${++leaseSequence}:${leaseOptions.leaseId ?? "lease"}`;
    const sessionId = leaseOptions.sessionId?.trim() || undefined;
    const leased = new Map<string, string>();
    const configuredServers = new Map<string, McpServerConfig>();
    const admittedCatalogs = new Map<string, McpToolDescriptor[]>();
    const managedEntries = new Set<PoolEntry>();
    let leaseClosed = false;
    let leaseClose: Promise<void> | undefined;
    let sessionStartupReported = false;

    const requireEntry = (serverName: string): PoolEntry => {
      const key = leased.get(serverName);
      const entry = key ? entries.get(key) : undefined;
      if (!entry) throw new Error(`MCP server is not leased by this session: ${serverName}`);
      return entry;
    };

    const release = async (serverName: string): Promise<void> => {
      const key = leased.get(serverName);
      if (!key) return;
      leased.delete(serverName);
      const entry = entries.get(key);
      if (!entry) return;
      if (!entry.refs.delete(leaseId)) return;
      options.telemetry?.releaseOwner({
        connectionId: entry.connectionContext.mcpConnectionId,
        ownerId: leaseId,
      });
      logger?.info("MCP connection lease released", {
        ...entry.connectionContext,
        event: "mcp.pool.lease.released",
        mcpLeaseId: leaseId,
        mcpServerName: serverName,
        refCount: entry.refs.size,
        ...(sessionId ? { sessionId } : {}),
      });
      if (entry.refs.size === 0) {
        if (entry.managed) {
          await closeEntry(entry);
          managedEntries.delete(entry);
        } else if (idleGraceMs <= 0) await closeEntry(entry);
        else scheduleClose(entry);
      }
    };

    const acquire = async (
      serverName: string,
      config: McpServerConfig,
      connectOptions: McpConnectOptions = {},
      startupCatalogs?: Map<string, McpToolDescriptor[]>,
    ): Promise<McpServerStatus> => {
      if (closed || leaseClosed) throw new Error("MCP connection lease is closed");
      connectOptions.signal?.throwIfAborted();
      const key = connectionKey({
        config,
        connectOptions,
        leaseId,
        serverName,
      });
      const previousKey = leased.get(serverName);
      if (previousKey && previousKey !== key && entries.get(previousKey)?.managed)
        await release(serverName);
      let entry = entries.get(key);
      const reuseConnection = !!entry;
      let ownerAdded = false;
      const catalogKey = startupCatalogKey(config, connectOptions, leaseId, serverName);
      const catalog = startupCatalogs && !connectOptions.forceReconnect ? catalogs.read(catalogKey, connectOptions) : undefined;
      if (entry) {
        if (entry.closeTimer) clearTimeout(entry.closeTimer);
        entry.closeTimer = undefined;
        const previousRefCount = entry.refs.size;
        entry.refs.add(leaseId);
        ownerAdded = entry.refs.size !== previousRefCount;
        const shouldRevalidate = Boolean(connectOptions.forceReconnect || connectOptions.revalidate || (connectOptions.useStartupCatalog && config.required));
        if (!catalog && shouldRevalidate) {
          await revalidateMcpPoolEntry(entry, config, connectOptions, logger, rememberCatalog);
        }
      } else {
        // 过去 pool、adapter 和 stdio PID 的日志彼此没有稳定关联键，无法从一个
        // session 追到实际 MCP 子进程。连接上下文在 entry 创建时固定，后续 lease 共用同一 ID。
        const connectionContext = createConnectionContext({
          config,
          connectOptions,
          sessionId,
        });
        options.telemetry?.registerConnection({
          connectionId: connectionContext.mcpConnectionId,
          isolation: connectionContext.mcpIsolation,
          serverName,
          ...(config.source ? { source: config.source.kind } : {}),
        });
        const adapter = options.createAdapter({
          connectionContext,
          config,
          serverName,
          workingDirectory: connectOptions.workingDirectory,
        });
        entry = {
          adapter,
          connectionContext,
          connecting: adapter.connectServer(serverName, config, connectOptions),
          catalogKey,
          key,
          refs: new Set([leaseId]),
          serverName,
          managed: config.type === "stdio" && config.projectEnvironment !== undefined,
        };
        entries.set(key, entry);
        ownerAdded = true;
        logger?.info("MCP pooled connection created", {
          ...connectionContext,
          event: "mcp.pool.connection.created",
          mcpServerName: serverName,
          transport: config.type,
        });
      }
      if (previousKey && previousKey !== key) {
        const previous = entries.get(previousKey);
        if (previous) {
          if (previous.refs.delete(leaseId)) {
            options.telemetry?.releaseOwner({
              connectionId: previous.connectionContext.mcpConnectionId,
              ownerId: leaseId,
            });
            logger?.info("MCP connection lease released", {
              ...previous.connectionContext,
              event: "mcp.pool.lease.released",
              mcpLeaseId: leaseId,
              mcpServerName: serverName,
              refCount: previous.refs.size,
              ...(sessionId ? { sessionId } : {}),
            });
            if (previous.refs.size === 0) {
              if (previous.managed) {
                await closeEntry(previous);
                managedEntries.delete(previous);
              } else if (idleGraceMs <= 0) await closeEntry(previous);
              else scheduleClose(previous);
            }
          }
        }
      }
      if (closed || leaseClosed) {
        entry.refs.delete(leaseId);
        if (entry.refs.size === 0) await closeEntry(entry);
        throw new Error("MCP connection lease closed during acquisition");
      }
      leased.set(serverName, key);
      if (entry.managed) managedEntries.add(entry);
      if (ownerAdded) {
        options.telemetry?.acquireOwner({
          connectionId: entry.connectionContext.mcpConnectionId,
          ownerId: leaseId,
          ...(sessionId ? { sessionId } : {}),
        });
      }
      if (previousKey !== key) {
        // workspace 隔离连接会被多个 session 共享，不能把首个 session 记成唯一 owner；
        // 单独记录 lease 生命周期才能准确表达多对一关系。
        logger?.info("MCP connection lease acquired", {
          ...entry.connectionContext,
          event: "mcp.pool.lease.acquired",
          mcpLeaseId: leaseId,
          mcpServerName: serverName,
          refCount: entry.refs.size,
          ...(sessionId ? { sessionId } : {}),
        });
      }
      const catalogUpdate = reuseConnection
        ? undefined
        : rememberCatalog(entry).catch(() => undefined);
      if (catalog && startupCatalogs) {
        startupCatalogs.set(serverName, catalog);
        admittedCatalogs.set(serverName, catalog);
        // 目录只提前放行准备阶段，实际调用仍等待同一池项的存活校验和重连。
        if (reuseConnection)
          void revalidateMcpPoolEntry(entry, config, connectOptions, logger, rememberCatalog).catch(
            () => undefined,
          );
        const status = (await entry.adapter.status())[serverName];
        return (
          status ?? {
            status: "connecting",
            transport: config.type,
            toolCount: 0,
            updatedAt: new Date().toISOString(),
          }
        );
      }
      const status = await entry.connecting;
      await catalogUpdate;
      return status;
    };

    const snapshot = async (
      startupCatalogs?: ReadonlyMap<string, McpToolDescriptor[]>,
    ): Promise<McpConnectionSnapshot> => {
      const statuses: Record<string, McpServerStatus> = {};
      const tools: McpToolDescriptor[] = [];
      populateDisabledMcpStatuses(configuredServers, statuses);
      for (const [serverName, key] of leased) {
        const entry = entries.get(key);
        if (!entry) continue;
        const status = (await entry.adapter.status())[serverName];
        if (status) statuses[serverName] = status;
        tools.push(...(startupCatalogs?.get(serverName) ?? (await entry.adapter.listTools())));
      }
      if (sessionId && !sessionStartupReported) {
        sessionStartupReported = true;
        options.telemetry?.recordSessionStartup({
          ...summarizeMcpPoolStartup(configuredServers, statuses),
          sessionId,
        });
      }
      return {
        statuses,
        tools,
        ...(startupCatalogs?.size ? { readyCatalogs: [...startupCatalogs.keys()] } : {}),
      };
    };

    return {
      async callTool(
        request: McpCallToolRequest,
        callOptions?: McpCallToolOptions,
      ): Promise<McpToolCallResult> {
        return await callMcpPoolTool(
          () => requireEntry(request.serverName),
          request,
          callOptions,
          admittedCatalogs.get(request.serverName),
          configuredServers.get(request.serverName)?.timeoutMs,
        );
      },
      close(): Promise<void> {
        if (leaseClose) return leaseClose;
        leaseClosed = true;
        leaseClose = (async () => {
          await Promise.all(Array.from(leased.keys(), release));
          await Promise.all(Array.from(managedEntries, closeEntry));
          managedEntries.clear();
        })();
        return leaseClose;
      },
      async connectConfiguredServers(
        servers: Record<string, McpServerConfig>,
        connectOptions: McpConnectOptions = {},
      ): Promise<McpConnectionSnapshot> {
        configuredServers.clear();
        admittedCatalogs.clear();
        for (const [serverName, config] of Object.entries(servers)) {
          configuredServers.set(serverName, config);
        }
        const configuredNames = new Set(Object.keys(servers));
        for (const serverName of Array.from(leased.keys())) {
          if (!configuredNames.has(serverName) || servers[serverName]?.enabled === false)
            await release(serverName);
        }
        const startupCatalogs = new Map<string, McpToolDescriptor[]>();
        // 根因：已禁用服务不应分配按会话隔离的连接池项与租约，否则每次 session/create 都刷出池创建与租约日志。
        await Promise.all(
          Object.entries(servers)
            .filter(([, config]) => config.enabled !== false)
            .map(([serverName, config]) =>
              acquire(
                serverName,
                config,
                { ...connectOptions, deferOnDemand: connectOptions.deferOnDemand ?? !connectOptions.revalidate },
                startupCatalogs,
              ),
            ),
        );
        return await snapshot(startupCatalogs);
      },
      async connectServer(
        serverName: string,
        config: McpServerConfig,
        connectOptions: McpConnectOptions = {},
      ): Promise<McpServerStatus> {
        return await acquire(serverName, config, connectOptions);
      },
      async disconnectServer(serverName: string): Promise<McpServerStatus | undefined> {
        const key = leased.get(serverName);
        const entry = key ? entries.get(key) : undefined;
        const status = entry ? (await entry.adapter.status())[serverName] : undefined;
        await release(serverName);
        admittedCatalogs.delete(serverName);
        return status
          ? {
              ...status,
              status: "disconnected",
              toolCount: 0,
              updatedAt: new Date().toISOString(),
            }
          : undefined;
      },
      async listTools(): Promise<McpToolDescriptor[]> {
        return (await snapshot()).tools;
      },
      async pingServer(serverName: string, pingOptions?: { timeoutMs?: number }): Promise<boolean> {
        const key = leased.get(serverName);
        const entry = key ? entries.get(key) : undefined;
        if (!entry) return false;
        return (await entry.adapter.pingServer?.(serverName, pingOptions)) ?? true;
      },
      async status(): Promise<Record<string, McpServerStatus>> {
        return (await snapshot()).statuses;
      },
    };
  };

  return {
    acquireLease,
    async close(): Promise<void> {
      closed = true;
      catalogs.clear();
      await Promise.all([...entries.values()].map(closeEntry));
    },
    stats: () => ({
      activeConnections: entries.size,
      pendingCloseConnections: [...entries.values()].filter((entry) => entry.refs.size === 0).length,
    }),
  };
}
