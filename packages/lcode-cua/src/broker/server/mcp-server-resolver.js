import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { BROKER_GENERATION_ENV, BROKER_SOCKET_ENV } from "../broker-protocol.js";
import {
  OFFICIAL_CUA_PLUGIN_ID,
  PLUGIN_AUTHORITY_ENV,
  clearCuaProductHelperAgentEnvUnavailable,
  falsey,
  helperError,
  isRecord,
  markCuaProductHelperAgentEnvUnavailable,
  truthy,
} from "./server-shared.js";

function parseJsonFile(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function readPluginEnabled(config) {
  if (!isRecord(config?.plugins)) return undefined;
  const enabled = config.plugins.enabledPlugins;
  if (!isRecord(enabled)) return undefined;
  return typeof enabled[OFFICIAL_CUA_PLUGIN_ID] === "boolean"
    ? enabled[OFFICIAL_CUA_PLUGIN_ID]
    : undefined;
}

function hasOfficialCuaPluginSuppression(config) {
  return (
    Array.isArray(config?.plugins?.suppressedBuiltins) &&
    config.plugins.suppressedBuiltins.includes(OFFICIAL_CUA_PLUGIN_ID)
  );
}

function isProjectConfigBoundary(directory) {
  try {
    const marker = statSync(join(directory, ".git"));
    return marker.isDirectory() || marker.isFile();
  } catch {
    return false;
  }
}

function discoverProjectConfigPaths(workingDirectory) {
  const start = resolve(workingDirectory);
  const directories = [];
  let current = start;
  while (true) {
    directories.push(current);
    if (isProjectConfigBoundary(current)) {
      directories.reverse();
      break;
    }
    const parent = dirname(current);
    if (parent === current) {
      // 与 CLI discovery 一致：找不到 worktree 边界时只信任显式工作目录。
      directories.splice(0, directories.length, start);
      break;
    }
    current = parent;
  }
  return directories.flatMap((directory) => [
    join(directory, "lcode.json"),
    join(directory, ".lcode", "config.json"),
  ]);
}

export function isOfficialCuaPluginEnabledForWorkspace(options = {}) {
  const env = options.env ?? process.env;
  if (falsey(env.LCODE_CUA_PRODUCT_HELPER)) return false;
  if (truthy(env.LCODE_CUA_DEV_MODE)) return true;
  const configs = [];
  if (isRecord(options.userConfig)) configs.push(options.userConfig);
  else {
    const home = env.LCODE_HOME?.trim() || join(homedir(), ".lcode");
    const userConfig = parseJsonFile(options.userConfigPath ?? join(home, "cli", "config.json"));
    if (userConfig) configs.push(userConfig);
  }
  if (isRecord(options.workspaceConfig)) configs.push(options.workspaceConfig);
  else if (typeof options.workingDirectory === "string" && options.workingDirectory.trim()) {
    const workspaceConfigPaths = options.workspaceConfigPath
      ? [options.workspaceConfigPath]
      : discoverProjectConfigPaths(options.workingDirectory.trim());
    for (const configPath of workspaceConfigPaths) {
      if (!existsSync(configPath)) continue;
      const workspaceConfig = parseJsonFile(configPath);
      if (workspaceConfig) configs.push(workspaceConfig);
    }
  }
  if (configs.some(hasOfficialCuaPluginSuppression)) return false;
  let pluginSystemEnabled = true;
  let enabled;
  for (const config of configs) {
    if (typeof config.plugins?.enabled === "boolean") {
      pluginSystemEnabled = config.plugins.enabled;
    }
    const decision = readPluginEnabled(config);
    if (decision !== undefined) enabled = decision;
  }
  // 与 CLI 的 Lemon 默认启用策略一致；旧实现仅认显式 true，会让缺省会话被 Helper 拒绝。
  return pluginSystemEnabled && (enabled ?? true);
}

function lcodeCuaArgLeaf(value) {
  const normalized = String(value ?? "")
    .trim()
    .replaceAll("\\", "/")
    .split(/[?#]/u, 1)[0]
    .replace(/\/$/u, "");
  return normalized
    .slice(normalized.lastIndexOf("/") + 1)
    .toLowerCase()
    .replaceAll("_", "-");
}

function matchesLCodeCuaSpec(value) {
  const leaf = lcodeCuaArgLeaf(value);
  return (
    leaf === "lcode-cua" ||
    leaf.startsWith("lcode-cua[") ||
    leaf.startsWith("lcode-cua@") ||
    leaf.startsWith("lcode-cua==") ||
    leaf.startsWith("lcode-cua.")
  );
}

function serverEnvironmentEntries(server) {
  if (Array.isArray(server?.env)) return server.env;
  if (isRecord(server?.env)) {
    return Object.entries(server.env).map(([name, value]) => ({ name, value: String(value) }));
  }
  return [];
}

export function isPotentialLCodeCuaAgentMcpServer(server) {
  if (!isRecord(server)) return false;
  const name = typeof server.name === "string" ? server.name.trim().toLowerCase() : "";
  if (
    name === "computer-use" ||
    name === "lcode-cua" ||
    name === "plugin:computer-use:computer-use"
  ) {
    return true;
  }
  if (
    serverEnvironmentEntries(server).some((entry) => {
      if (!isRecord(entry) || entry.name !== "LCODE_PLUGIN_ID") return false;
      return entry.value === OFFICIAL_CUA_PLUGIN_ID;
    })
  ) {
    return true;
  }
  if (typeof server.command === "string" && matchesLCodeCuaSpec(server.command)) return true;
  return Array.isArray(server.args) && server.args.some(matchesLCodeCuaSpec);
}

function withBrokerEnvironment(server, handle) {
  const filtered = serverEnvironmentEntries(server).filter(
    (entry) =>
      isRecord(entry) &&
      entry.name !== BROKER_SOCKET_ENV &&
      entry.name !== PLUGIN_AUTHORITY_ENV &&
      entry.name !== BROKER_GENERATION_ENV,
  );
  const env = [
    ...filtered,
    { name: BROKER_SOCKET_ENV, value: handle.socketPath },
    { name: PLUGIN_AUTHORITY_ENV, value: handle.pluginAuthority },
    { name: BROKER_GENERATION_ENV, value: String(handle.generation ?? 0) },
  ];
  return { ...server, env };
}

export function createCuaProductMcpServerResolver(host, options = {}) {
  let readyFlight;
  let restartFlight;
  let recoveryNeeded = false;
  const completedOnboardingSessions = new Set();

  const restartHost = async (restartOptions) => {
    if (restartFlight) return restartFlight;
    restartFlight = (async () => {
      if (options.hasActiveTurn?.()) {
        recoveryNeeded = true;
        throw helperError(
          "Computer Use Helper restart is deferred while a Computer Use turn is active.",
          "helper_busy",
        );
      }
      let handle;
      if (host.restartAfterCurrentStartPreservingTransport) {
        handle = (await host.restartAfterCurrentStartPreservingTransport(restartOptions)).handle;
      } else if (host.restartAfterCurrentStart) {
        await restartOptions?.beforeFreshStart?.();
        handle = await host.restartAfterCurrentStart();
      } else {
        await restartOptions?.beforeFreshStart?.();
        handle = await host.restart();
      }
      recoveryNeeded = false;
      clearCuaProductHelperAgentEnvUnavailable(host);
      return handle;
    })().finally(() => {
      restartFlight = undefined;
    });
    return restartFlight;
  };

  const ensureReady = async () => {
    if (readyFlight) return readyFlight;
    readyFlight = (async () => {
      if (host.running && host.socketPath && host.pluginAuthority) {
        try {
          await host.checkHealth?.(options.healthTimeoutMs ?? 1_000);
          recoveryNeeded = false;
          return {
            socketPath: host.socketPath,
            pipSocketPath: host.pipSocketPath ?? undefined,
            pluginAuthority: host.pluginAuthority,
            generation: host.generation ?? 0,
          };
        } catch {
          recoveryNeeded = true;
        }
      }
      const handle = await (recoveryNeeded ? restartHost() : host.start());
      if (
        !isRecord(handle) ||
        typeof handle.socketPath !== "string" ||
        !handle.socketPath.trim() ||
        typeof handle.pluginAuthority !== "string" ||
        !handle.pluginAuthority.trim()
      ) {
        throw helperError(
          "Computer Use Helper returned invalid transport credentials.",
          "invalid_response",
        );
      }
      return handle;
    })().finally(() => {
      readyFlight = undefined;
    });
    return readyFlight;
  };

  return {
    async resolveMcpServers(servers) {
      if (!Array.isArray(servers) || !servers.some(isPotentialLCodeCuaAgentMcpServer)) {
        return servers;
      }
      try {
        const handle = await ensureReady();
        return servers.map((server) =>
          isPotentialLCodeCuaAgentMcpServer(server)
            ? withBrokerEnvironment(server, handle)
            : server,
        );
      } catch (error) {
        markCuaProductHelperAgentEnvUnavailable(host);
        options.onDiagnostic?.("helper_unavailable", error);
        return servers.filter((server) => !isPotentialLCodeCuaAgentMcpServer(server));
      }
    },
    async restart() {
      await restartHost();
    },
    async restartAfterPermissionGrant(onboardingSessionId) {
      const sessionId =
        typeof onboardingSessionId === "string" && onboardingSessionId.trim()
          ? onboardingSessionId.trim()
          : undefined;
      if (sessionId && completedOnboardingSessions.has(sessionId)) return;
      const refreshSocketPath = host.socketPath ?? host.reservedTransport?.socketPath ?? null;
      await restartHost({
        beforeFreshStart: () => options.publishRefreshMarker?.(refreshSocketPath),
      });
      if (sessionId) {
        completedOnboardingSessions.add(sessionId);
        if (completedOnboardingSessions.size > 128) {
          completedOnboardingSessions.delete(completedOnboardingSessions.values().next().value);
        }
      }
    },
  };
}
