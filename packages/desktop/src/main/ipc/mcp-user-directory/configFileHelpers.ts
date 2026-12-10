import type { SettingsDirectoryLocation } from "@lcode/shared";
import type { McpConfigKeyName } from "./types.js";
import { isRecord } from "./utils.js";

const ENABLED_KEY = "enabled";
const LEGACY_ENABLE_KEY = "enable";

export function readServerMapFromJson(
  parsed: Record<string, unknown>,
  configKeyName: McpConfigKeyName,
): Record<string, Record<string, unknown>> {
  if (configKeyName === "mcp.servers") {
    const mcp = parsed.mcp;
    if (!isRecord(mcp)) return {};
    return isRecord(mcp.servers) ? (mcp.servers as Record<string, Record<string, unknown>>) : {};
  }
  const rawServerMap = parsed[configKeyName];
  return isRecord(rawServerMap) ? (rawServerMap as Record<string, Record<string, unknown>>) : {};
}

export function writeServerMapToJson(
  current: Record<string, unknown>,
  configKeyName: McpConfigKeyName,
  servers: Record<string, Record<string, unknown>>,
): Record<string, unknown> {
  if (configKeyName !== "mcp.servers") {
    return { ...current, [configKeyName]: servers };
  }
  const currentMcp = isRecord(current.mcp) ? current.mcp : {};
  return {
    ...current,
    mcp: { ...currentMcp, servers },
  };
}

export function readServerEnabled(config: Record<string, unknown>): boolean {
  return config[ENABLED_KEY] !== false;
}

export function setServerEnabled(
  config: Record<string, unknown>,
  enabled: boolean,
): Record<string, unknown> {
  const { [LEGACY_ENABLE_KEY]: _legacyEnable, [ENABLED_KEY]: _enabled, ...rest } = config;
  return enabled ? rest : { ...rest, [ENABLED_KEY]: false };
}

export function normalizeUpsertServerConfig(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const disabled = config[LEGACY_ENABLE_KEY] === false || config[ENABLED_KEY] === false;
  return setServerEnabled(config, !disabled);
}

export function migrateLegacyEnableFlag(serverMap: Record<string, Record<string, unknown>>): {
  servers: Record<string, Record<string, unknown>>;
  changed: boolean;
} {
  let changed = false;
  const migrated: Record<string, Record<string, unknown>> = {};
  for (const [name, config] of Object.entries(serverMap)) {
    if (!isRecord(config) || !(LEGACY_ENABLE_KEY in config)) {
      migrated[name] = config;
      continue;
    }
    changed = true;
    const disabled = config[LEGACY_ENABLE_KEY] === false || config[ENABLED_KEY] === false;
    migrated[name] = setServerEnabled(config, !disabled);
  }
  return { servers: migrated, changed };
}

export function removeLegacyMcpEnabledOverride(
  config: Record<string, unknown>,
  location: SettingsDirectoryLocation,
  name: string,
): { config: Record<string, unknown>; changed: boolean } {
  if (!isRecord(config.mcp) || !isRecord(config.mcp[location.directoryPath])) {
    return { config, changed: false };
  }
  const mcpConfig = { ...config.mcp };
  const pathConfig = { ...(mcpConfig[location.directoryPath] as Record<string, unknown>) };
  if (!(name in pathConfig)) {
    return { config, changed: false };
  }
  delete pathConfig[name];
  if (Object.keys(pathConfig).length > 0) {
    mcpConfig[location.directoryPath] = pathConfig;
  } else {
    delete mcpConfig[location.directoryPath];
  }
  return { config: { ...config, mcp: mcpConfig }, changed: true };
}
