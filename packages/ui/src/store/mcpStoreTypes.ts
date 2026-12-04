import type {
  LCodeAgentMcpServer,
  LCodeMcpListMode,
  LCodeMcpServer,
  LCodeMcpServerStatusSnapshot,
  McpConfig,
  McpServerConfig,
  McpServerStatus,
  McpSource,
  NativeMcpServerRecord,
  SettingsDirectoryLocation,
} from "@lcode/shared";
import type { McpDirectoryService, MigrateLegacyResult } from "@/store/mcpStoreDesktop.js";

export interface UpdateServerStatusOptions {
  invalidateStatusListRequests?: boolean;
}

export interface McpMutationOptions {
  directoryService?: McpDirectoryService | null;
  location?: SettingsDirectoryLocation;
  workspaceIdentity?: string;
}

export interface McpStoreState {
  config: McpConfig;
  nativeServers: NativeMcpServerRecord[];
  servers: LCodeMcpServer[];
  statusSnapshots: Record<string, LCodeMcpServerStatusSnapshot>;
  currentProjectPath: string;
  currentWorkspaceIdentity?: string;
  enabledStates: Record<string, boolean>;
  deletedPreloadMcpServers: Set<string>;
  isConfigLoaded: boolean;
  currentSessionId: string | null;
  loadConfig: () => void;
  loadMcpFromUserDirectory: (
    directoryService?: McpDirectoryService | null,
    workspaceIdentity?: string,
  ) => Promise<boolean>;
  ensureLoadedForWorkspace: (
    workspacePath?: string,
    directoryService?: McpDirectoryService | null,
    workspaceIdentity?: string,
  ) => Promise<boolean>;
  saveConfig: () => void;
  addMcpServer: (name: string, config: McpServerConfig) => void;
  updateMcpServer: (name: string, config: McpServerConfig) => void;
  deleteMcpServer: (name: string) => void;
  addScopedMcpServer: (
    source: McpSource,
    name: string,
    config: McpServerConfig,
    projectPath?: string,
    options?: McpMutationOptions,
  ) => Promise<void>;
  updateScopedMcpServer: (
    source: McpSource,
    name: string,
    config: McpServerConfig,
    projectPath?: string,
    options?: McpMutationOptions,
  ) => Promise<void>;
  deleteScopedMcpServer: (
    source: McpSource,
    name: string,
    projectPath?: string,
    options?: McpMutationOptions,
  ) => Promise<void>;
  addLCodeAgentMcpServer: (name: string, config: McpServerConfig, projectPath?: string) => void;
  updateLCodeAgentMcpServer: (name: string, config: McpServerConfig, projectPath?: string) => void;
  deleteLCodeAgentMcpServer: (name: string, projectPath?: string) => void;
  toggleServer: (id: string, enabled: boolean, options?: McpMutationOptions) => Promise<void>;
  updateServerStatus: (
    id: string,
    status: McpServerStatus,
    error?: string,
    options?: UpdateServerStatusOptions,
  ) => void;
  beginServerStatusListRefresh: (mode?: LCodeMcpListMode) => number;
  markServerStatusListRefreshFailed: (
    error: string,
    requestEpoch: number,
    mode?: LCodeMcpListMode,
  ) => void;
  mergeServerStatusSnapshots: (
    statuses: Record<string, LCodeMcpServerStatusSnapshot>,
    requestEpoch: number,
    mode?: "connect" | "status",
  ) => void;
  getServer: (id: string) => LCodeMcpServer | undefined;
  setCurrentProjectPath: (
    path: string,
    workspaceIdentity?: string,
    directoryService?: McpDirectoryService | null,
  ) => void;
  getEnabledMcpServersForLCode: (provider: string) => LCodeAgentMcpServer[];
  checkAllServerStatus: (
    tester: (config: McpServerConfig) => Promise<{ success: boolean; error?: string }>,
  ) => Promise<void>;
  mergePreloadedMcpServers: (preloaded: Record<string, McpServerConfig>) => void;
  deletePreloadedMcpServer: (source: McpSource, name: string) => void;
  setCurrentSessionId: (sessionId: string | null) => void;
  migrateLegacyCommonMcp: () => Promise<MigrateLegacyResult>;
}
