/* eslint-disable max-lines -- MCP store 集中维护配置加载、持久化、状态刷新与运行时状态合并，拆分会增加跨状态同步复杂度。 */
/**
 * MCP (Model Context Protocol) UI State Store
 */
import { create } from "zustand";
import type {
  LCodeAgentMcpServer,
  CliMcpSource,
  McpConfig,
  McpScope,
  McpServerConfig,
  McpSource,
  NativeMcpServerRecord,
  LCodeMcpListMode,
  LCodeMcpServer,
  SettingsDirectoryLocation,
} from "@lcode/shared";
import { convertToLCodeAgentMcpServer } from "@lcode/shared";
import { logger } from "@/shared/lib/logger.js";
import {
  fetchNativeMcpServers,
  migrateLegacyCommonMcpFromDesktop,
  persistCliMcpToUserDirectory,
  type McpDirectoryService,
  type McpPlatformService,
} from "./mcpStoreDesktop.js";
import type { McpMutationOptions, McpStoreState } from "./mcpStoreTypes.js";
export type { McpMutationOptions } from "./mcpStoreTypes.js";
import {
  importLegacyCommonServersToLCodeAgent,
  migrateStoredCommonMcpToLCodeAgent,
} from "./mcpStoreMigration.js";
import {
  buildServerList,
  DEFAULT_MCP_CONFIG,
  getServerPriority,
  loadPersistedConfig,
  makeServerId,
  MCP_DELETED_PRELOAD_KEY,
  safeReadJson,
  safeWriteJson,
} from "./mcpStoreHelpers.js";
import { isRemoteWorkspaceDisconnectedError } from "@/features/remote-connection/model/remoteWorkspaceServiceError.js";
import { mergeMcpServerStatusSnapshots } from "./mcpStoreStatusList.js";

let mcpPlatformService: McpPlatformService | null = null;
let mcpDirectoryService: McpDirectoryService | null = null;

export function setMcpStorePlatform(platform: McpPlatformService | null): void {
  mcpPlatformService = platform;
}

export function setMcpStoreDirectoryService(service: McpDirectoryService | null): void {
  mcpDirectoryService = service;
}

export const useMcpStore = create<McpStoreState>((set, get) => {
  let loadMcpPromise: Promise<boolean> | null = null;
  let loadMcpWorkspaceKey: string | null = null;
  let loadMcpDirectoryService: McpDirectoryService | null = null;
  const statusListEpochs: Record<LCodeMcpListMode, number> = {
    connect: 0,
    status: 0,
  };

  function invalidateStatusListRequests(): void {
    statusListEpochs.connect += 1;
    statusListEpochs.status += 1;
  }

  function resolveMcpDirectoryService(
    directoryService?: McpDirectoryService | null,
    workspaceIdentity?: string | null,
  ): McpDirectoryService | null {
    const effectiveWorkspaceIdentity = workspaceIdentity ?? get().currentWorkspaceIdentity;
    // 修复依据：仅桌面端本地工作区走 Electron platform 路径（以保留旧 common MCP 迁移）；
    // 远端工作区与 Web 模式（mcpPlatformService === null）一律走目标 host 的 directoryService。
    if (!effectiveWorkspaceIdentity?.trim() && mcpPlatformService) {
      return null;
    }
    return directoryService ?? mcpDirectoryService;
  }

  function commitState(partial: {
    config?: McpConfig;
    enabledStates?: Record<string, boolean>;
    nativeServers?: NativeMcpServerRecord[];
  }): Partial<McpStoreState> {
    const state = get();
    const nextConfig = partial.config ?? state.config;
    const nextNativeServers = partial.nativeServers ?? state.nativeServers;
    const nextEnabledStates = partial.enabledStates ?? state.enabledStates;
    return {
      config: nextConfig,
      enabledStates: nextEnabledStates,
      nativeServers: nextNativeServers,
      servers: buildServerList(
        nextConfig,
        nextNativeServers,
        nextEnabledStates,
        state.deletedPreloadMcpServers,
        state.servers,
      ),
    };
  }

  function updateNativeServer(
    source: CliMcpSource,
    name: string,
    config: McpServerConfig,
    projectPath?: string,
    location?: SettingsDirectoryLocation,
  ) {
    const nativeServers = get().nativeServers.slice();
    const targetIndex = nativeServers.findIndex(
      (server) =>
        server.source === source && server.name === name && server.projectPath === projectPath,
    );
    const enabled = config.enabled !== false && config.enable !== false;
    if (targetIndex >= 0) {
      const existing = nativeServers[targetIndex];
      if (!existing) return;
      nativeServers[targetIndex] = { ...existing, config, enabled };
    } else {
      const scope: McpScope = projectPath ? "workspace" : "user";
      nativeServers.push({
        source,
        scope,
        name,
        config,
        enabled,
        projectPath,
        ...(location ? { location } : {}),
      });
    }
    set(commitState({ nativeServers }));
  }

  async function persistScopedChange(
    source: McpSource,
    payload: {
      action: "upsert" | "delete";
      source: CliMcpSource;
      name: string;
      config?: McpServerConfig;
      projectPath?: string;
      location?: SettingsDirectoryLocation;
    },
    options?: McpMutationOptions,
  ): Promise<void> {
    if (source === "mcp") return;
    // 修复依据：写操作必须使用调用方显式解析的 target directoryService，失败时抛出错误给 UI，
    // 禁止静默吞错或回退到全局单例 mcpDirectoryService 导致跨 host 误写。
    await persistCliMcpToUserDirectory(
      mcpPlatformService,
      payload,
      resolveMcpDirectoryService(options?.directoryService, options?.workspaceIdentity),
    );
  }

  return {
    config: { ...DEFAULT_MCP_CONFIG },
    nativeServers: [],
    servers: [],
    statusSnapshots: {},
    currentProjectPath: "",
    currentWorkspaceIdentity: undefined,
    enabledStates: {},
    deletedPreloadMcpServers: new Set(),
    isConfigLoaded: false,
    currentSessionId: null,

    loadConfig: () => {
      const config = loadPersistedConfig();
      // MCP 启停状态已经迁移到 ~/.lcode/cli/config.json，不能再读取旧 localStorage，
      // 否则旧的本地开关会覆盖新的 LCode Agent 配置来源。
      const enabledStates: Record<string, boolean> = {};
      const deletedPreload = new Set<string>(safeReadJson<string[]>(MCP_DELETED_PRELOAD_KEY, []));
      const servers = buildServerList(config, [], enabledStates, deletedPreload, []);
      set({
        config,
        nativeServers: [],
        enabledStates,
        deletedPreloadMcpServers: deletedPreload,
        servers,
        statusSnapshots: {},
        isConfigLoaded: true,
      });
    },

    loadMcpFromUserDirectory: async (directoryService, workspaceIdentity) => {
      if (typeof window === "undefined") {
        return false;
      }

      const requestWorkspacePath = get().currentProjectPath || undefined;
      const requestWorkspaceIdentity = workspaceIdentity ?? get().currentWorkspaceIdentity;
      const requestWorkspaceKey = requestWorkspaceIdentity?.trim() || requestWorkspacePath || "";
      const requestedDirectoryService = resolveMcpDirectoryService(
        directoryService,
        requestWorkspaceIdentity,
      );
      if (
        loadMcpPromise &&
        loadMcpWorkspaceKey === requestWorkspaceKey &&
        loadMcpDirectoryService === requestedDirectoryService
      ) {
        return await loadMcpPromise;
      }
      if (loadMcpPromise) {
        await loadMcpPromise;
      }

      const latestWorkspacePath = get().currentProjectPath || undefined;
      const latestWorkspaceIdentity = get().currentWorkspaceIdentity;
      const latestWorkspaceKey = latestWorkspaceIdentity?.trim() || latestWorkspacePath || "";
      if (latestWorkspaceKey !== requestWorkspaceKey) {
        return false;
      }
      const activeDirectoryService = resolveMcpDirectoryService(
        directoryService,
        latestWorkspaceIdentity,
      );
      if (
        loadMcpPromise &&
        loadMcpWorkspaceKey === latestWorkspaceKey &&
        loadMcpDirectoryService === activeDirectoryService
      ) {
        return await loadMcpPromise;
      }

      loadMcpWorkspaceKey = latestWorkspaceKey;
      loadMcpDirectoryService = activeDirectoryService;
      loadMcpPromise = (async () => {
        try {
          logger.info(
            `[mcpStore] loadMcpFromUserDirectory workspace=${latestWorkspacePath ?? "<none>"} identity=${latestWorkspaceIdentity ?? "<none>"}`,
          );
          let servers = await fetchNativeMcpServers(
            mcpPlatformService,
            { workspacePath: latestWorkspacePath },
            activeDirectoryService,
          );
          if (!activeDirectoryService && mcpPlatformService) {
            servers = await migrateStoredCommonMcpToLCodeAgent(
              mcpPlatformService,
              servers,
              latestWorkspacePath,
            );
          }
          const currentState = get();
          const currentWorkspaceKey =
            currentState.currentWorkspaceIdentity?.trim() || currentState.currentProjectPath;
          if (currentWorkspaceKey !== latestWorkspaceKey) {
            return false;
          }
          set(commitState({ nativeServers: servers, enabledStates: {} }));
          return true;
        } catch (e) {
          if (!isRemoteWorkspaceDisconnectedError(e)) {
            logger.warn("[mcpStore] loadMcpFromUserDirectory failed", String(e));
          }
          return false;
        } finally {
          loadMcpPromise = null;
          loadMcpWorkspaceKey = null;
          loadMcpDirectoryService = null;
        }
      })();

      return await loadMcpPromise;
    },

    ensureLoadedForWorkspace: async (workspacePath, directoryService, workspaceIdentity) => {
      if (!get().isConfigLoaded) {
        get().loadConfig();
      }

      const normalizedWorkspacePath = workspacePath ?? "";
      const normalizedWorkspaceIdentity = workspaceIdentity?.trim() || undefined;
      if (
        normalizedWorkspacePath !== get().currentProjectPath ||
        normalizedWorkspaceIdentity !== get().currentWorkspaceIdentity
      ) {
        get().setCurrentProjectPath(
          normalizedWorkspacePath,
          normalizedWorkspaceIdentity,
          directoryService,
        );
      }

      return await get().loadMcpFromUserDirectory(directoryService, normalizedWorkspaceIdentity);
    },

    saveConfig: () => {
      const { deletedPreloadMcpServers } = get();
      safeWriteJson(MCP_DELETED_PRELOAD_KEY, Array.from(deletedPreloadMcpServers));
    },

    addMcpServer: (name, config) => get().addLCodeAgentMcpServer(name, config),
    updateMcpServer: (name, config) => get().updateLCodeAgentMcpServer(name, config),
    deleteMcpServer: (name) => get().deleteLCodeAgentMcpServer(name),
    addScopedMcpServer: async (source, name, config, projectPath, options) => {
      invalidateStatusListRequests();
      const targetSource: CliMcpSource = source === "mcp" ? "zcodeagentmcp" : source;
      await persistScopedChange(
        targetSource,
        {
          action: "upsert",
          source: targetSource,
          name,
          config,
          projectPath,
          location: options?.location,
        },
        options,
      );
      updateNativeServer(targetSource, name, config, projectPath, options?.location);
    },
    updateScopedMcpServer: async (source, name, config, projectPath, options) => {
      invalidateStatusListRequests();
      const targetSource: CliMcpSource = source === "mcp" ? "zcodeagentmcp" : source;
      const existingLocation =
        options?.location ??
        get().nativeServers.find(
          (server) =>
            server.source === targetSource &&
            server.name === name &&
            server.projectPath === projectPath,
        )?.location;
      await persistScopedChange(
        targetSource,
        {
          action: "upsert",
          source: targetSource,
          name,
          config,
          projectPath,
          location: existingLocation,
        },
        options,
      );
      updateNativeServer(targetSource, name, config, projectPath, existingLocation);
    },
    deleteScopedMcpServer: async (source, name, projectPath, options) => {
      invalidateStatusListRequests();
      const targetSource: CliMcpSource = source === "mcp" ? "zcodeagentmcp" : source;
      const existing = get().nativeServers.find(
        (server) =>
          server.source === targetSource &&
          server.name === name &&
          server.projectPath === projectPath,
      );
      const location = options?.location ?? existing?.location;
      await persistScopedChange(
        targetSource,
        {
          action: "delete",
          source: targetSource,
          name,
          projectPath,
          location,
        },
        options,
      );
      const deletedId = makeServerId(targetSource, name, projectPath, location?.source);
      const nextEnabledStates = { ...get().enabledStates };
      delete nextEnabledStates[deletedId];
      set(
        commitState({
          enabledStates: nextEnabledStates,
          nativeServers: get().nativeServers.filter(
            (server) =>
              !(
                server.source === targetSource &&
                server.name === name &&
                server.projectPath === projectPath
              ),
          ),
        }),
      );
    },
    addLCodeAgentMcpServer: (name, config, projectPath) => {
      void get().addScopedMcpServer("zcodeagentmcp", name, config, projectPath);
    },
    updateLCodeAgentMcpServer: (name, config, projectPath) => {
      void get().updateScopedMcpServer("zcodeagentmcp", name, config, projectPath);
    },
    deleteLCodeAgentMcpServer: (name, projectPath) => {
      void get().deleteScopedMcpServer("zcodeagentmcp", name, projectPath);
    },

    toggleServer: async (id, enabled, options) => {
      invalidateStatusListRequests();
      const targetServer = get().servers.find((server) => server.id === id);
      if (targetServer && targetServer.source !== "mcp") {
        await persistCliMcpToUserDirectory(
          mcpPlatformService,
          {
            action: "set-enabled",
            source: targetServer.source,
            name: targetServer.name,
            enabled,
            projectPath: targetServer.projectPath,
            location: options?.location ?? targetServer.location,
          },
          resolveMcpDirectoryService(options?.directoryService, options?.workspaceIdentity),
        );
      }

      set((state) => {
        const nextEnabledStates = { ...state.enabledStates, [id]: enabled };
        const nextNativeServers = targetServer
          ? state.nativeServers.map((native) =>
              native.source === targetServer.source &&
              native.name === targetServer.name &&
              native.projectPath === targetServer.projectPath
                ? { ...native, enabled }
                : native,
            )
          : state.nativeServers;
        return {
          enabledStates: nextEnabledStates,
          nativeServers: nextNativeServers,
          servers: state.servers.map((s) => (s.id === id ? { ...s, enabled } : s)),
        };
      });
    },

    updateServerStatus: (id, status, error, options) => {
      if (options?.invalidateStatusListRequests !== false) {
        invalidateStatusListRequests();
      }
      set((state) => ({
        servers: state.servers.map((s) =>
          s.id === id
            ? {
                ...s,
                status,
                authorization: undefined,
                error,
                failureKind: status === "error" ? "connection_failed" : undefined,
                serverRequestId: undefined,
                toolCount: status === "connected" ? s.toolCount : undefined,
                changed: status === "error" ? s.changed : false,
                lastConnected: status === "connected" ? new Date() : s.lastConnected,
              }
            : s,
        ),
      }));
    },

    beginServerStatusListRefresh: (mode = "connect") => {
      statusListEpochs[mode] += 1;
      const requestEpoch = statusListEpochs[mode];
      if (mode === "status") {
        // OAuth 1s status-only 轮询只读取 runtime snapshot；不能反复清空
        // authorization/toolCount 或把用户同时编辑的其他 MCP 投影成 connecting。
        return requestEpoch;
      }
      // agent 侧 mcp/list 会等待所有 MCP 连接完成才返回；如果插件 MCP 还在 30s 超时中，
      // 修改 timeoutMs 后本地列表会长时间停在 unknown，看起来像没有立即重新检查。
      set((state) => ({
        servers: state.servers.map((server) => {
          const enabled = state.enabledStates[server.id] ?? server.enabled;
          if (
            server.source !== "zcodeagentmcp" ||
            !enabled ||
            (!server.changed && server.status !== "unknown")
          ) {
            return server;
          }
          return {
            ...server,
            status: "connecting",
            authorization: undefined,
            error: undefined,
            failureKind: undefined,
            serverRequestId: undefined,
            toolCount: undefined,
          };
        }),
      }));
      return requestEpoch;
    },

    markServerStatusListRefreshFailed: (error, requestEpoch, mode = "connect") => {
      if (requestEpoch !== statusListEpochs[mode] || mode === "status") {
        // OAuth 轮询是只读的 best-effort status 请求；临时失败不能清空已有
        // authorization snapshot，也不能把同一列表中仍在连接的 MCP 批量标红。
        return;
      }
      set((state) => ({
        statusSnapshots: {},
        servers: state.servers.map((server) => {
          const enabled = state.enabledStates[server.id] ?? server.enabled;
          if (server.source !== "zcodeagentmcp" || !enabled || server.status !== "connecting") {
            return server;
          }
          return {
            ...server,
            status: "error",
            authorization: undefined,
            error,
            failureKind: "status_unavailable",
            serverRequestId: undefined,
            toolCount: undefined,
          };
        }),
      }));
    },

    mergeServerStatusSnapshots: (statuses, requestEpoch, mode = "connect") => {
      if (requestEpoch !== statusListEpochs[mode]) {
        return;
      }
      set((state) => {
        const nextStatusSnapshots =
          mode === "status" ? { ...state.statusSnapshots, ...statuses } : statuses;
        return {
          statusSnapshots: nextStatusSnapshots,
          servers: mergeMcpServerStatusSnapshots(state.servers, nextStatusSnapshots, {
            // OAuth 轮询的 status-only 响应可能只包含 pending 子集。
            // 缺失项不能按全量 mcp/list 处理，否则会把其他 MCP 误标为 agent 未返回。
            markMissingConnectingAsError: mode !== "status",
          }),
        };
      });
    },

    getServer: (id) => get().servers.find((s) => s.id === id),

    setCurrentProjectPath: (path, workspaceIdentity, directoryService) => {
      invalidateStatusListRequests();
      const {
        config,
        currentProjectPath,
        currentWorkspaceIdentity,
        deletedPreloadMcpServers,
        enabledStates,
        isConfigLoaded,
        nativeServers,
        servers,
      } = get();
      const normalizedWorkspaceIdentity = workspaceIdentity?.trim() || undefined;
      const workspaceChanged =
        path !== currentProjectPath || normalizedWorkspaceIdentity !== currentWorkspaceIdentity;
      const nextNativeServers = workspaceChanged ? [] : nativeServers;
      // 修复依据：切工作区/宿主时清空 enabledStates，避免旧宿主的开关覆盖新宿主同名 server。
      const nextEnabledStates = workspaceChanged ? {} : enabledStates;
      set({
        currentProjectPath: path,
        currentWorkspaceIdentity: normalizedWorkspaceIdentity,
        nativeServers: nextNativeServers,
        enabledStates: nextEnabledStates,
        statusSnapshots: {},
        servers: buildServerList(
          config,
          nextNativeServers,
          nextEnabledStates,
          deletedPreloadMcpServers,
          workspaceChanged ? [] : servers,
        ),
      });
      if (isConfigLoaded && workspaceChanged) {
        // 切换到远程 workspace 后配置加载是异步的；等待期间必须先清空 A 的
        // user-level MCP，不能把其 env/header/OAuth clientSecret 暂存为 B 的可发送配置。
        void get().loadMcpFromUserDirectory(directoryService, normalizedWorkspaceIdentity);
      }
    },

    getEnabledMcpServersForLCode: (_provider) => {
      const { servers, enabledStates, currentProjectPath } = get();
      const candidates = new Map<string, LCodeMcpServer>();

      for (const server of servers) {
        const isEnabled = enabledStates[server.id] ?? server.enabled;
        if (!isEnabled) continue;
        if (server.source !== "zcodeagentmcp") continue;
        if (server.scope === "workspace" && server.projectPath !== currentProjectPath) continue;

        const existing = candidates.get(server.name);
        if (!existing || getServerPriority(server) > getServerPriority(existing)) {
          candidates.set(server.name, server);
        }
      }

      const result: LCodeAgentMcpServer[] = [];
      for (const server of candidates.values()) {
        const lcodeAgentServer = convertToLCodeAgentMcpServer(
          server.name,
          server.config,
          server.scope === "user",
        );
        if (lcodeAgentServer) result.push(lcodeAgentServer);
      }
      return result;
    },

    checkAllServerStatus: async (tester) => {
      for (const server of get().servers) {
        const isEnabled = get().enabledStates[server.id] ?? server.enabled;
        if (!isEnabled || (!server.changed && server.status !== "unknown")) continue;

        get().updateServerStatus(server.id, "connecting");
        try {
          const result = await tester(server.config);
          get().updateServerStatus(
            server.id,
            result.success ? "connected" : "error",
            result.success ? undefined : (result.error ?? "Connection failed"),
          );
        } catch (e) {
          get().updateServerStatus(server.id, "error", String(e));
        }
      }
    },

    mergePreloadedMcpServers: (preloaded) => {
      const { deletedPreloadMcpServers, nativeServers } = get();
      const targetSource: CliMcpSource = "zcodeagentmcp";
      const nextNativeServers = nativeServers.slice();
      let changed = false;

      for (const [name, cfg] of Object.entries(preloaded)) {
        const serverId = makeServerId(targetSource, name);
        const exists = nextNativeServers.some(
          (server) => server.source === targetSource && server.name === name && !server.projectPath,
        );
        if (deletedPreloadMcpServers.has(serverId) || exists) continue;
        nextNativeServers.push({
          source: targetSource,
          scope: "user",
          name,
          config: cfg,
          enabled: true,
        });
        persistScopedChange(targetSource, {
          action: "upsert",
          source: targetSource,
          name,
          config: cfg,
        });
        changed = true;
      }

      if (!changed) return;
      set(commitState({ nativeServers: nextNativeServers }));
    },

    deletePreloadedMcpServer: (source, name) => {
      const targetSource: CliMcpSource = source === "mcp" ? "zcodeagentmcp" : source;
      const key = makeServerId(targetSource, name);
      persistScopedChange(targetSource, { action: "delete", source: targetSource, name });
      set((state) => {
        const nextDeleted = new Set(state.deletedPreloadMcpServers);
        nextDeleted.add(key);
        safeWriteJson(MCP_DELETED_PRELOAD_KEY, Array.from(nextDeleted));
        const nextNativeServers = state.nativeServers.filter(
          (server) =>
            !(server.source === targetSource && server.name === name && !server.projectPath),
        );
        return {
          deletedPreloadMcpServers: nextDeleted,
          nativeServers: nextNativeServers,
          servers: buildServerList(
            state.config,
            nextNativeServers,
            state.enabledStates,
            nextDeleted,
            state.servers,
          ),
        };
      });
    },

    setCurrentSessionId: (sessionId) => set({ currentSessionId: sessionId }),

    migrateLegacyCommonMcp: async () => {
      const result = await migrateLegacyCommonMcpFromDesktop(mcpPlatformService);
      const latestWorkspacePath = get().currentProjectPath || undefined;
      const currentNativeServers =
        get().nativeServers.length > 0
          ? get().nativeServers
          : await fetchNativeMcpServers(mcpPlatformService, { workspacePath: latestWorkspacePath });
      const migration = await importLegacyCommonServersToLCodeAgent(
        mcpPlatformService,
        result.servers ?? {},
        currentNativeServers,
        result.sourcePath,
      );
      if (migration.changed) {
        const servers = await fetchNativeMcpServers(mcpPlatformService, {
          workspacePath: latestWorkspacePath,
        });
        set(commitState({ nativeServers: servers }));
      }
      return migration;
    },
  };
});
