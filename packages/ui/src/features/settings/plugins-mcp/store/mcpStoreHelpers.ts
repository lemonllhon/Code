import type {
  McpConfig,
  McpServerConfig,
  McpSource,
  NativeMcpServerRecord,
  LCodeMcpServer,
} from "@lcode/shared";

const MCP_CONFIG_KEY = "lcode-mcp-config";
export const MCP_DELETED_PRELOAD_KEY = "lcode-mcp-deleted-preload";

export const DEFAULT_MCP_CONFIG: McpConfig = {
  mcp: { mcpServers: {} },
  zcodeagentmcp: { mcpServers: {}, projects: {} },
};

export function safeReadJson<T>(key: string, fallback: T): T {
  try {
    if (typeof window === "undefined") return fallback;
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function safeWriteJson(key: string, value: unknown): void {
  try {
    if (typeof window !== "undefined") {
      localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // ignore storage errors
  }
}

export function loadPersistedConfig(): McpConfig {
  return { ...DEFAULT_MCP_CONFIG };
}

export function readLegacyCommonMcpServers(): Record<string, McpServerConfig> {
  const saved = safeReadJson<Record<string, unknown>>(MCP_CONFIG_KEY, {});
  const legacyServers = (saved.mcp as { mcpServers?: Record<string, McpServerConfig> } | undefined)
    ?.mcpServers;
  return legacyServers && typeof legacyServers === "object" ? legacyServers : {};
}

export function clearLegacyCommonMcpServers(): void {
  try {
    if (typeof window !== "undefined") {
      localStorage.removeItem(MCP_CONFIG_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function hashKeyPart(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function toScopeKey(projectPath?: string): string {
  if (!projectPath) {
    return "global";
  }

  const normalized = projectPath.replace(/[\\/]+$/, "");
  if (!normalized) {
    return "workspace";
  }

  const segments = normalized.split(/[\\/]+/).filter(Boolean);
  const label =
    segments.length >= 2
      ? `${segments[segments.length - 2]}-${segments[segments.length - 1]}`
      : (segments[0] ?? "workspace");
  // 修复依据：附带完整路径短哈希，避免仅末两段相同的工作区路径产生 serverId 冲突。
  return `${label}-${hashKeyPart(normalized.replaceAll("\\", "/"))}`;
}

function toIdKey(value: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return normalized || "default";
}

export function makeServerId(
  source: McpSource,
  name: string,
  projectPath?: string,
  directorySource?: NonNullable<NativeMcpServerRecord["location"]>["source"],
): string {
  const sourceKey =
    source === "zcodeagentmcp" && directorySource && directorySource !== "zcode"
      ? `${source}-${directorySource}`
      : source;
  const normalizedName = toIdKey(name);
  const nameKey =
    normalizedName === name.trim().toLowerCase()
      ? normalizedName
      : `${normalizedName}-${hashKeyPart(name)}`;
  return `${sourceKey}-${toIdKey(toScopeKey(projectPath))}-${nameKey}`;
}

export function buildServerList(
  _config: McpConfig,
  nativeServers: NativeMcpServerRecord[],
  enabledStates: Record<string, boolean>,
  deletedPreload: Set<string>,
  existingServers: LCodeMcpServer[],
): LCodeMcpServer[] {
  const existingById = new Map(existingServers.map((s) => [s.id, s]));

  function makeServer(
    serverId: string,
    name: string,
    serverConfig: McpServerConfig,
    source: McpSource,
    scope: LCodeMcpServer["scope"],
    enabledBySource?: boolean,
    projectPath?: string,
    file?: LCodeMcpServer["file"],
    location?: LCodeMcpServer["location"],
  ): LCodeMcpServer {
    const prev = existingById.get(serverId);
    const configChanged = prev ? !isSameMcpServerConfig(prev.config, serverConfig) : true;
    return {
      id: serverId,
      name,
      config: serverConfig,
      // 修复依据：以最新磁盘来源 enabledBySource 优先于旧内存 prev?.enabled，防止外部改盘或切宿主后被旧启用态覆盖。
      enabled: enabledStates[serverId] ?? enabledBySource ?? prev?.enabled ?? true,
      changed: prev ? prev.changed || configChanged : true,
      status: configChanged ? "unknown" : (prev?.status ?? "unknown"),
      error: configChanged ? undefined : prev?.error,
      failureKind: configChanged ? undefined : prev?.failureKind,
      serverRequestId: configChanged ? undefined : prev?.serverRequestId,
      authorization: configChanged ? undefined : prev?.authorization,
      toolCount: configChanged ? undefined : prev?.toolCount,
      toolNames: configChanged ? undefined : prev?.toolNames,
      connectDurationMs: configChanged ? undefined : prev?.connectDurationMs,
      listToolsDurationMs: configChanged ? undefined : prev?.listToolsDurationMs,
      lastConnected: configChanged ? undefined : prev?.lastConnected,
      source,
      scope,
      projectPath,
      location,
      file,
    };
  }

  const servers: LCodeMcpServer[] = [];

  for (const server of nativeServers) {
    const serverId = makeServerId(
      server.source,
      server.name,
      server.projectPath,
      server.location?.source,
    );
    if (!deletedPreload.has(serverId)) {
      servers.push(
        makeServer(
          serverId,
          server.name,
          server.config,
          server.source,
          server.scope,
          server.enabled,
          server.projectPath,
          server.file,
          server.location,
        ),
      );
    }
  }

  return servers;
}

function isSameMcpServerConfig(left: McpServerConfig, right: McpServerConfig): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function getServerPriority(server: LCodeMcpServer): number {
  if (server.scope === "workspace") return 2;
  if (server.scope === "user") return 1;
  return 0;
}
