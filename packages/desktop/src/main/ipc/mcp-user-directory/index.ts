/**
 * MCP 用户目录模块 - 主入口
 */

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import type {
  CliMcpSource,
  LoadCliMcpFromUserDirectoryRequest,
  LoadCliMcpFromUserDirectoryResult,
  McpScope,
  SettingsDirectoryLocation,
  SettingsDirectorySource,
  NativeMcpServerRecord,
  SaveCliMcpToUserDirectoryRequest,
} from "@lcode/shared";
import { withFileLock } from "@lcode/shared/node";
import { getConfiguredDataBaseDir } from "@lcode/services/desktop-main";
import type { McpConfigKeyName } from "./types.js";
import { isRecord, readJsonObject, writeTextAtomic } from "./utils.js";
import {
  migrateLegacyEnableFlag,
  normalizeUpsertServerConfig,
  readServerEnabled,
  readServerMapFromJson,
  removeLegacyMcpEnabledOverride,
  setServerEnabled,
  writeServerMapToJson,
} from "./configFileHelpers.js";

// 重新导出类型和函数
export type { McpConfigKeyName, McpSourceDescriptor } from "./types.js";
export { MCP_SOURCE_DESCRIPTORS, getSourceDescriptor } from "./types.js";
export { migrateLegacyCommonMcp } from "./legacy.js";

interface DirectoryMcpDescriptor {
  source: CliMcpSource;
  directorySource: SettingsDirectorySource;
  userConfigDirSegments: string[];
  workspaceConfigDirSegments: string[];
  fileName: string;
  format: "json";
  configKeyName: McpConfigKeyName;
}

const LCODE_MCP_DESCRIPTOR: DirectoryMcpDescriptor = {
  source: "zcodeagentmcp",
  directorySource: "zcode",
  userConfigDirSegments: [".lcode", "cli"],
  workspaceConfigDirSegments: [".lcode"],
  fileName: "config.json",
  format: "json",
  configKeyName: "mcp.servers",
};

const AGENTS_MCP_DESCRIPTOR: DirectoryMcpDescriptor = {
  source: "zcodeagentmcp",
  directorySource: "agents",
  userConfigDirSegments: [".agents"],
  workspaceConfigDirSegments: [".agents"],
  fileName: "mcp.json",
  format: "json",
  configKeyName: "mcpServers",
};

const DIRECTORY_MCP_DESCRIPTORS: readonly DirectoryMcpDescriptor[] = [
  LCODE_MCP_DESCRIPTOR,
  AGENTS_MCP_DESCRIPTOR,
];

function resolveUserHomeDir(): string {
  // 修复依据：优先遵循 LCODE_DATA_BASE_DIR 与 setDataBaseDir，避免自定义资料目录时与 CLI 读写分离。
  const envDataBaseDir = process.env.LCODE_DATA_BASE_DIR?.trim();
  if (envDataBaseDir) return envDataBaseDir;
  const configured = getConfiguredDataBaseDir();
  if (configured) return configured;
  const envHome = process.env.HOME?.trim() || process.env.USERPROFILE?.trim();
  return envHome && envHome.length > 0 ? envHome : homedir();
}

function buildDirectoryConfigPath(
  descriptor: DirectoryMcpDescriptor,
  scope: Exclude<McpScope, "common">,
  workspacePath?: string,
): string {
  const baseDir = scope === "user" ? resolveUserHomeDir() : workspacePath;
  if (!baseDir) {
    throw new Error(
      `Missing workspace path for ${descriptor.directorySource} workspace MCP config`,
    );
  }
  const segments =
    scope === "user" ? descriptor.userConfigDirSegments : descriptor.workspaceConfigDirSegments;
  return join(baseDir, ...segments, descriptor.fileName);
}

function getUserCliConfigPath(): string {
  return buildDirectoryConfigPath(LCODE_MCP_DESCRIPTOR, "user");
}

function buildDirectoryMcpLocation(
  descriptor: DirectoryMcpDescriptor,
  scope: Exclude<McpScope, "common">,
  workspacePath?: string,
): SettingsDirectoryLocation {
  const filePath = buildDirectoryConfigPath(descriptor, scope, workspacePath);
  return {
    source: descriptor.directorySource,
    scope: scope === "workspace" ? "project" : "user",
    directoryPath: dirname(filePath),
    ...(workspacePath ? { projectPath: workspacePath } : {}),
  };
}

function findDescriptorByLocation(location: SettingsDirectoryLocation): DirectoryMcpDescriptor {
  const descriptor = DIRECTORY_MCP_DESCRIPTORS.find(
    (item) => item.directorySource === location.source,
  );
  if (!descriptor) {
    throw new Error(`Unsupported MCP settings directory source: ${location.source}`);
  }
  return descriptor;
}

async function cleanupLegacyMcpEnabledOverride(
  location: SettingsDirectoryLocation,
  name: string,
): Promise<void> {
  const userConfigPath = getUserCliConfigPath();
  await withFileLock(userConfigPath, async () => {
    const userConfig = (await readJsonObject(userConfigPath)) ?? {};
    const result = removeLegacyMcpEnabledOverride(userConfig, location, name);
    if (result.changed) {
      await writeTextAtomic(userConfigPath, `${JSON.stringify(result.config, null, 2)}\n`);
    }
  });
}

async function writeServerEnabledToFile(
  descriptor: DirectoryMcpDescriptor,
  location: SettingsDirectoryLocation,
  name: string,
  enabled: boolean,
): Promise<void> {
  const scope: Exclude<McpScope, "common"> = location.scope === "project" ? "workspace" : "user";
  const workspacePath = scope === "workspace" ? location.projectPath : undefined;
  const filePath = buildDirectoryConfigPath(descriptor, scope, workspacePath);
  await withFileLock(filePath, async () => {
    const current = (await readJsonObject(filePath)) ?? {};
    const serverMap = readServerMapFromJson(current, descriptor.configKeyName);
    const currentServer = serverMap[name];
    if (!isRecord(currentServer)) return;
    const nextServerMap = {
      ...serverMap,
      [name]: setServerEnabled(currentServer, enabled),
    };
    let next = writeServerMapToJson(current, descriptor.configKeyName, nextServerMap);
    const legacyCleanup = removeLegacyMcpEnabledOverride(next, location, name);
    if (legacyCleanup.changed) {
      next = legacyCleanup.config;
    }
    await writeTextAtomic(filePath, `${JSON.stringify(next, null, 2)}\n`);
  });
}

async function readDirectoryServersFromFile(
  descriptor: DirectoryMcpDescriptor,
  scope: Exclude<McpScope, "common">,
  workspacePath?: string,
): Promise<NativeMcpServerRecord[]> {
  const filePath = buildDirectoryConfigPath(descriptor, scope, workspacePath);

  try {
    const raw = await readFile(filePath, "utf-8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const migration = migrateLegacyEnableFlag(
      readServerMapFromJson(parsed, descriptor.configKeyName),
    );
    let serverMap = migration.servers;

    if (migration.changed) {
      try {
        await withFileLock(filePath, async () => {
          const latestParsed = (await readJsonObject(filePath)) ?? parsed;
          const latestMigration = migrateLegacyEnableFlag(
            readServerMapFromJson(latestParsed, descriptor.configKeyName),
          );
          serverMap = latestMigration.servers;
          if (!latestMigration.changed) return;
          const next = writeServerMapToJson(
            latestParsed,
            descriptor.configKeyName,
            latestMigration.servers,
          );
          await writeTextAtomic(filePath, `${JSON.stringify(next, null, 2)}\n`);
        });
      } catch (error) {
        console.warn("[mcp-user-directory] legacy enable migration failed:", filePath, error);
      }
    }

    const location = buildDirectoryMcpLocation(descriptor, scope, workspacePath);
    return Object.entries(serverMap).map(([name, config]) => ({
      source: descriptor.source,
      scope,
      name,
      config,
      enabled: readServerEnabled(config),
      projectPath: scope === "workspace" ? workspacePath : undefined,
      location,
      file: {
        format: descriptor.format,
        filePath,
      },
    }));
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

async function readDirectoryServersFromPreferredSources(
  scope: Exclude<McpScope, "common">,
  workspacePath?: string,
): Promise<NativeMcpServerRecord[]> {
  const lcodeServers = await readDirectoryServersFromFile(
    LCODE_MCP_DESCRIPTOR,
    scope,
    workspacePath,
  );
  if (lcodeServers.length > 0) {
    return lcodeServers;
  }
  return readDirectoryServersFromFile(AGENTS_MCP_DESCRIPTOR, scope, workspacePath);
}

export async function loadCliMcpFromUserDirectory(
  request?: LoadCliMcpFromUserDirectoryRequest,
): Promise<LoadCliMcpFromUserDirectoryResult> {
  const servers: NativeMcpServerRecord[] = [];
  if (request?.workspacePath) {
    servers.push(
      ...(await readDirectoryServersFromPreferredSources("workspace", request.workspacePath)),
    );
  }
  servers.push(...(await readDirectoryServersFromPreferredSources("user", request?.workspacePath)));
  return { servers };
}

export async function saveCliMcpToUserDirectory(
  payload: SaveCliMcpToUserDirectoryRequest,
): Promise<void> {
  const scope: Exclude<McpScope, "common"> = payload.projectPath ? "workspace" : "user";
  if (payload.action === "set-enabled") {
    if (typeof payload.enabled !== "boolean") {
      throw new Error("Missing enabled value for MCP set-enabled action");
    }
    const location =
      payload.location ??
      buildDirectoryMcpLocation(LCODE_MCP_DESCRIPTOR, scope, payload.projectPath);
    await writeServerEnabledToFile(
      findDescriptorByLocation(location),
      location,
      payload.name,
      payload.enabled,
    );
    await cleanupLegacyMcpEnabledOverride(location, payload.name);
    return;
  }

  // 修复依据：对来自 `.agents/mcp.json` 的配置编辑/删除按 payload.location 落回原文件，
  // 且全链路加文件锁，防止与 hooks/commands/skills 并发写 config.json 相互覆盖。
  const descriptor = payload.location
    ? findDescriptorByLocation(payload.location)
    : LCODE_MCP_DESCRIPTOR;
  const filePath = buildDirectoryConfigPath(descriptor, scope, payload.projectPath);
  const agentsFallbackRecords =
    payload.action === "upsert" && descriptor.directorySource === "zcode"
      ? await readDirectoryServersFromFile(AGENTS_MCP_DESCRIPTOR, scope, payload.projectPath).catch(
          () => [],
        )
      : [];

  await withFileLock(filePath, async () => {
    const current = (await readJsonObject(filePath)) ?? {};
    const migrated = migrateLegacyEnableFlag(
      readServerMapFromJson(current, descriptor.configKeyName),
    ).servers;
    const nextServers: Record<string, Record<string, unknown>> = Object.keys(migrated).length ===
      0 && agentsFallbackRecords.length > 0
      ? Object.fromEntries(
          agentsFallbackRecords.map((record) => [
            record.name,
            normalizeUpsertServerConfig(record.config),
          ]),
        )
      : { ...migrated };

    if (payload.action === "upsert") {
      if (!payload.config) {
        throw new Error("Missing MCP config for upsert action");
      }
      nextServers[payload.name] = normalizeUpsertServerConfig(payload.config);
    } else {
      delete nextServers[payload.name];
    }

    const next = writeServerMapToJson(current, descriptor.configKeyName, nextServers);
    await writeTextAtomic(filePath, `${JSON.stringify(next, null, 2)}\n`);
  });
}
