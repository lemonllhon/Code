import {
  getCapturedLCodeCuaBrokerCredentials,
  LCODE_CUA_OFFICIAL_PLUGIN_ID,
  LCODE_CUA_PLUGIN_AUTHORITY_ENV_KEY,
  LCODE_PLUGIN_ID_ENV_KEY,
} from "@lcode/shared";
import { registerMcpTools, traceContextToLogContext } from "../deps.js";
import type { McpConnectionSnapshot, McpServerConfig, TraceContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";

const MCP_SESSION_OAUTH_AUTHORIZATION_TIMEOUT_MS = 15_000;
export const MCP_OPTIONAL_FOREGROUND_WAIT_MS = 2_500;

/**
 * 只有同时携带 resolver 注入的官方 plugin id 和本进程私有 authority 的 server 才能共享
 * Computer Use 项目授权。server 名、tool 名和 manifest env 都可被第三方仿造，不能单独作为信任依据。
 */
export function computeOfficialCuaServerNames(
  servers: Record<string, McpServerConfig>,
  trustedServerNames: ReadonlySet<string>,
): Set<string> {
  const expectedAuthority = getCapturedLCodeCuaBrokerCredentials().pluginAuthority;
  const names = new Set<string>();
  if (!expectedAuthority) return names;

  for (const [name, config] of Object.entries(servers)) {
    if (!trustedServerNames.has(name)) continue;
    if (config.type !== "stdio") continue;
    if (
      config.env?.[LCODE_PLUGIN_ID_ENV_KEY]?.trim().toLowerCase() !==
        LCODE_CUA_OFFICIAL_PLUGIN_ID ||
      config.env?.[LCODE_CUA_PLUGIN_AUTHORITY_ENV_KEY]?.trim() !== expectedAuthority
    ) {
      continue;
    }
    names.add(name);
  }
  return names;
}

export function startMcpStartup(
  this: AgentRuntimeInternal,
  traceContext: TraceContext,
): Promise<McpConnectionSnapshot> | undefined {
  if (this.mcpInitialized) return this.mcpStartupPromise;
  this.mcpInitialized = true;

  if (!this.mcpPort || this.config.mcp?.enabled === false) {
    this.mcpToolsRegistered = true;
    return undefined;
  }

  const servers = this.config.mcp?.servers ?? {};
  if (Object.keys(servers).length === 0) {
    const startup = Promise.all([this.mcpPort.status(), this.mcpPort.listTools()])
      .then(([statuses, tools]) => ({ statuses, tools }))
      .catch((error) => {
        this.logger?.warn("MCP existing tool discovery failed", {
          ...traceContextToLogContext(traceContext),
          error: error instanceof Error ? error.message : String(error),
          event: "mcp.existing_tools.failed",
          module: "core.runtime",
          status: "failed",
        });
        return { statuses: {}, tools: [] };
      });
    this.mcpStartupPromise = this.trackResidencyBlockingWork(startup);
    return this.mcpStartupPromise;
  }

  const startedAt = Date.now();
  const startup = this.mcpPort
    .connectConfiguredServers(servers, {
      // authorization_code MCP 无人完成浏览器授权时，session 启动过去会等默认 5 分钟，
      // 导致模型请求迟迟不发出；session 只等 15s，授权入口由设置页 mcp/list 展示。
      oauthAuthorizationTimeoutMs: MCP_SESSION_OAUTH_AUTHORIZATION_TIMEOUT_MS,
      useStartupCatalog: true,
      trace: traceContext,
      workingDirectory: this.workingDirectory,
      workspaceIdentity: this.config.workspaceIdentity?.toString(),
      // 托管运行环境引用进入连接 key（spec §9.3 P2-05）：revision 变化后旧连接
      // 不复用为新环境的连接；缺省 = 非托管，旧行为不变。
      ...(this.config.workspaceBinding?.environmentRef
        ? { environmentRef: this.config.workspaceBinding.environmentRef }
        : {}),
    })
    .then((snapshot) => {
      const statusCounts = Object.values(snapshot.statuses).reduce<Record<string, number>>(
        (counts, status) => {
          counts[status.status] = (counts[status.status] ?? 0) + 1;
          return counts;
        },
        {},
      );
      this.logger?.info("MCP startup completed", {
        ...traceContextToLogContext(traceContext),
        durationMs: Date.now() - startedAt,
        event: "mcp.startup.completed",
        module: "core.runtime",
        serverCount: Object.keys(servers).length,
        status: "completed",
        statusCounts,
        toolCount: snapshot.tools.length,
      });
      return snapshot;
    })
    .catch((error) => {
      this.logger?.warn("MCP startup failed", {
        ...traceContextToLogContext(traceContext),
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error),
        event: "mcp.startup.failed",
        module: "core.runtime",
        status: "failed",
      });
      return { statuses: {}, tools: [] };
    });
  this.mcpStartupPromise = this.trackResidencyBlockingWork(startup);
  this.logger?.debug("MCP startup scheduled", {
    ...traceContextToLogContext(traceContext),
    event: "mcp.startup.scheduled",
    module: "core.runtime",
    serverCount: Object.keys(servers).length,
    status: "started",
  });
  return this.mcpStartupPromise;
}

async function awaitStartupWithSoftDeadline(
  startup: Promise<McpConnectionSnapshot>,
  softDeadlineMs: number,
  signal?: AbortSignal,
): Promise<{ timedOut: false; snapshot: McpConnectionSnapshot } | { timedOut: true }> {
  signal?.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      startup.then((snapshot) => ({ timedOut: false as const, snapshot })),
      new Promise<{ timedOut: true }>((resolve, reject) => {
        timer = setTimeout(() => resolve({ timedOut: true }), softDeadlineMs);
        (timer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.();
        if (signal) {
          onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
          signal.addEventListener("abort", onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export async function initializeMcp(
  this: AgentRuntimeInternal,
  traceContext: TraceContext,
  options?: { softDeadlineMs?: number; signal?: AbortSignal },
): Promise<void> {
  if (this.mcpToolsRegistered) return;

  const startup = this.startMcpStartup(traceContext);
  const mcpPort = this.mcpPort;
  if (!startup || !mcpPort) {
    this.mcpToolsRegistered = true;
    return;
  }
  const configuredServers = this.config.mcp?.servers ?? {};
  const serverCount = Object.keys(configuredServers).length;
  const hasRequiredServer = Object.values(configuredServers).some(
    (server) => server.enabled !== false && Boolean(server.required),
  );

  let snapshot: McpConnectionSnapshot;
  if (
    !hasRequiredServer &&
    options?.softDeadlineMs !== undefined &&
    Number.isFinite(options.softDeadlineMs) &&
    options.softDeadlineMs >= 0
  ) {
    // 根因：非必选外部 MCP 服务慢启动或待授权时，此前会无上限阻塞首轮准备（实测可达 11s+）。
    // 修复依据：无 required 服务时前台最多软等待有界窗口；超时先放行当前步并在后台继续建连，待就绪后在下一步边界注册工具。
    const outcome = await awaitStartupWithSoftDeadline(
      startup,
      options.softDeadlineMs,
      options.signal,
    );
    if (outcome.timedOut) {
      this.logger?.info("Optional MCP startup exceeded foreground soft deadline; continuing turn", {
        ...traceContextToLogContext(traceContext),
        event: "mcp.startup.deferred_background",
        module: "core.runtime",
        serverCount,
        softDeadlineMs: options.softDeadlineMs,
      });
      return;
    }
    snapshot = outcome.snapshot;
  } else {
    snapshot = await startup;
  }
  const requiredUnavailable = Object.entries(this.config.mcp?.servers ?? {})
    .filter(
      ([name, server]) =>
        server.enabled !== false &&
        server.required &&
        snapshot.statuses[name]?.status !== "connected" &&
        !(server.startupReadiness === "catalog" && snapshot.readyCatalogs?.includes(name)),
    )
    .map(([name]) => name);
  if (requiredUnavailable.length) {
    // 启动失败的快照只属于本轮。后续输入重新连接，不复用失败的启动任务。
    if (this.mcpStartupPromise === startup) {
      this.mcpInitialized = false;
      this.mcpStartupPromise = undefined;
    }
    throw new Error(`Required MCP servers are unavailable: ${requiredUnavailable.join(", ")}`);
  }

  try {
    const registered = registerMcpTools(this.registry, mcpPort, snapshot.tools, {
      allowedTools: this.config.toolAllowlist,
      disallowedTools: this.config.toolDisallowlist,
      officialCuaServerNames: computeOfficialCuaServerNames(
        this.config.mcp?.servers ?? {},
        new Set(this.config.mcp?.trustedOfficialCuaServerNames ?? []),
      ),
    });
    if (registered.length > 0) {
      this.invalidateToolCache();
    }
    this.logger?.info("MCP tools registered", {
      ...traceContextToLogContext(traceContext),
      event: "mcp.tools.registered",
      module: "core.runtime",
      registeredToolCount: registered.length,
      serverCount,
      status: "completed",
    });
  } catch (error) {
    this.mcpToolsRegistered = true;
    this.logger?.warn("MCP initialization failed", {
      ...traceContextToLogContext(traceContext),
      error: error instanceof Error ? error.message : String(error),
      event: "mcp.initialization.failed",
      module: "core.runtime",
      status: "failed",
    });
  }
  this.mcpToolsRegistered = true;
}
