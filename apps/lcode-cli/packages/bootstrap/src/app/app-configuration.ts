import { join } from "node:path";
import { resolvePath } from "@lcode/adapters/config";
import {
  completeOfficialPluginCacheMigration,
  retireLegacyZCodePluginInventory,
} from "@lcode/adapters/plugins";
import { OFFICIAL_PLUGIN_DEFINITIONS } from "./official-plugin-definitions.js";
import { officialPluginCacheRoot } from "./bundled-plugin-cache.js";
import { resolveLCodeRuntimeEnv } from "@lcode/shared";
import { getCliStorageRoot, getModelIoDir, projectIdFromDirectory } from "./paths.js";
import {
  asLocalSettingStore,
  openStartupSessionStore,
  readProjectPermissionMode,
} from "./session-store.js";
import { resolvePluginRuntimeFeatures } from "./plugin-runtime-features.js";
import { resolveAppRuntimeConfig } from "./runtime-config.js";
import { resolveBuiltInNodeReplMcpServers } from "./built-in-node-repl.js";
import { teamAllowsRole } from "@lcode/shared/specialist-role-presets";
import { loadPluginAgentProfiles, loadLCodeAgentProfiles } from "../subagents.js";
import { resolveStartupPlugins } from "./startup-marks.js";
import type { AppStartupContext } from "./app-startup-context.js";
import { withPluginStorageLock } from "../lib/plugin-storage-lock.js";

/**
 * 进程级幂等缓存：同一 pluginStorageRoot 的一次性旧库存清理与官方插件缓存迁移
 * 过去在每次冷恢复/建 App 时都重复加文件锁并扫描目录；同一 CLI 进程内完成后无需重复执行。
 * 失败路径不写入 completed 集合，保留后续重试机会。
 */
const completedLegacyPluginInventoryRetirements = new Set<string>();
const inFlightLegacyPluginInventoryRetirements = new Map<string, Promise<string[]>>();
const completedOfficialPluginCacheMigrations = new Set<string>();
const inFlightOfficialPluginCacheMigrations = new Map<string, Promise<void>>();

function runOncePerPluginStorageRoot<T>(
  completed: Set<string>,
  inFlight: Map<string, Promise<T>>,
  pluginStorageRoot: string,
  skippedValue: T,
  task: () => Promise<T>,
): Promise<T> {
  if (completed.has(pluginStorageRoot)) return Promise.resolve(skippedValue);
  const existing = inFlight.get(pluginStorageRoot);
  if (existing) return existing;
  const promise = task()
    .then((result) => {
      completed.add(pluginStorageRoot);
      return result;
    })
    .finally(() => {
      if (inFlight.get(pluginStorageRoot) === promise) inFlight.delete(pluginStorageRoot);
    });
  inFlight.set(pluginStorageRoot, promise);
  return promise;
}

export async function prepareAppConfiguration(startup: AppStartupContext) {
  const { options, configResult, workingDirectory, logger, startupTimer } = startup;
  const storageRoot = resolvePath(configResult.config.storage.dir);
  const cliStorageRoot = getCliStorageRoot(storageRoot);
  const pluginStorageRoot = options.pluginStorageRoot ?? join(cliStorageRoot, "plugins");
  const retiredInventory = await runOncePerPluginStorageRoot(
    completedLegacyPluginInventoryRetirements,
    inFlightLegacyPluginInventoryRetirements,
    pluginStorageRoot,
    [],
    () =>
      withPluginStorageLock(pluginStorageRoot, () =>
        retireLegacyZCodePluginInventory(pluginStorageRoot),
      ),
  );
  if (retiredInventory.length > 0) {
    logger.info("Legacy ZCode plugin inventory retired", {
      removedEntryCount: retiredInventory.length,
    });
  }
  const modelIoDir = getModelIoDir(
    cliStorageRoot,
    resolveLCodeRuntimeEnv(options.env ?? process.env) === "development",
  );
  const workspaceIdentity =
    options.runtimeConfig?.workspaceIdentity?.trim() ||
    options.runtimeConfig?.memory?.workspaceIdentity;
  // 根因：Worktree 会话的 workingDirectory 是临时工作树目录，直接用其查询 agents-state.json 会丢失源项目的角色团队、隔离授权与模型方案。
  // 修复依据：存在 workspaceBinding.originWorkspacePath 时，统一按源项目路径与源项目身份解析角色策略及模型方案，检出目录继续提供 .lcode/agents。
  const originBinding = options.runtimeConfig?.workspaceBinding;
  const policyWorkspacePath = originBinding?.originWorkspacePath?.trim() || undefined;
  const policyWorkspaceIdentity = policyWorkspacePath
    ? originBinding?.originWorkspaceIdentity?.trim() || undefined
    : undefined;
  const lcodeSubagentProfileOutcome = await loadLCodeAgentProfiles({
    workspaceIdentity,
    policyWorkspacePath,
    policyWorkspaceIdentity,
    logger,
    storageRoot,
    workingDirectory,
  });
  const lcodeSubagentProfiles = lcodeSubagentProfileOutcome.profiles;
  const pluginOutcome = resolveStartupPlugins({
    cliStorageRoot,
    configResult,
    env: options.env,
    logger,
    options,
    startupTimer,
    workingDirectory,
  });
  await runOncePerPluginStorageRoot(
    completedOfficialPluginCacheMigrations,
    inFlightOfficialPluginCacheMigrations,
    pluginStorageRoot,
    undefined,
    () =>
      withPluginStorageLock(pluginStorageRoot, () =>
        completeOfficialPluginCacheMigration(
          pluginStorageRoot,
          OFFICIAL_PLUGIN_DEFINITIONS.map((definition) => ({
            name: definition.name,
            version: definition.version,
            rootPath: officialPluginCacheRoot(pluginStorageRoot, definition),
            requiredPaths: definition.requiredSeedPaths ?? [],
          })),
        ),
      ).then(() => undefined),
  );
  const pluginSubagentProfiles = loadPluginAgentProfiles({
    logger,
    plugins: pluginOutcome.plugins,
    reservedProfileNames: lcodeSubagentProfileOutcome.reservedNames,
    teamRoles: lcodeSubagentProfileOutcome.teamRoles,
    disabledAgentIds: lcodeSubagentProfileOutcome.disabledAgentIds,
    modelSelectionOverrides: lcodeSubagentProfileOutcome.pluginAgentModelSelectionOverrides,
  }).profiles;
  const pluginRuntimeFeatures = resolvePluginRuntimeFeatures(pluginOutcome);
  const builtInMcpServers = resolveBuiltInNodeReplMcpServers({
    pluginOutcome,
    workingDirectory,
  });
  // 用户目录已在 loader 前完成原地迁移；不能给项目/插件旧身份加内存兼容旁路。
  const subagentProfiles = [...lcodeSubagentProfiles, ...pluginSubagentProfiles];
  const readLiveRoleRoster = async () => {
    const latestLCode = await loadLCodeAgentProfiles({
      logger,
      storageRoot,
      workingDirectory,
      workspaceIdentity,
      policyWorkspacePath,
      policyWorkspaceIdentity,
      skipMigration: true,
    });
    const latestPluginProfiles = loadPluginAgentProfiles({
      logger,
      plugins: pluginOutcome.plugins,
      reservedProfileNames: latestLCode.reservedNames,
      teamRoles: latestLCode.teamRoles,
      disabledAgentIds: latestLCode.disabledAgentIds,
      modelSelectionOverrides: latestLCode.pluginAgentModelSelectionOverrides,
    }).profiles;
    return {
      modelPlanPolicy: latestLCode.modelPlanPolicy,
      teamRestricted: latestLCode.teamRoles !== undefined,
      profiles: [
        ...(options.runtimeConfig?.subagents?.profiles ?? []).filter((profile) =>
          teamAllowsRole(latestLCode.teamRoles, profile.name),
        ),
        ...latestLCode.profiles,
        ...latestPluginProfiles,
      ],
      autoRoleDelegation: latestLCode.autoRoleDelegation,
      // 合并保留启动期显式传入的 runtimeConfig 覆写，避免热读磁盘后静默抹掉调用方注入的覆写。
      builtInModelSelectionOverrides: {
        ...latestLCode.builtInModelSelectionOverrides,
        ...options.runtimeConfig?.subagents?.builtInModelSelectionOverrides,
      },
      workflowRoleModelSelectionOverrides: {
        ...latestLCode.workflowRoleModelSelectionOverrides,
        ...options.runtimeConfig?.subagents?.workflowRoleModelSelectionOverrides,
      },
    };
  };
  const ownsSessionStore = options.sessionStore === undefined;
  const sessionStore =
    options.sessionStore ?? (await openStartupSessionStore(configResult, startupTimer));
  const localSettingStore = asLocalSettingStore(sessionStore);
  const projectID = projectIdFromDirectory(workingDirectory);
  const persistedMode = options.runtimeConfig?.mode
    ? undefined
    : readProjectPermissionMode(localSettingStore, projectID);
  let { configuredMcpServers, runtimeConfig, untrustedProjectMcpServers } = resolveAppRuntimeConfig(
    {
      cliStorageRoot,
      configResult,
      options,
      persistedMode,
      pluginHooks: pluginOutcome.hooks,
      pluginMcpServers: pluginOutcome.mcpServers,
      builtInMcpServers,
      pluginRuntimeFeatures,
      builtInSubagentModelSelectionOverrides:
        lcodeSubagentProfileOutcome.builtInModelSelectionOverrides,
      workflowRoleModelSelectionOverrides:
        lcodeSubagentProfileOutcome.workflowRoleModelSelectionOverrides,
      autoRoleDelegation: lcodeSubagentProfileOutcome.autoRoleDelegation,
      readLiveRoleRoster,
      subagentOutputRootDir: join(cliStorageRoot, "agents"),
      subagentProfiles,
      modelPlanPolicy: lcodeSubagentProfileOutcome.modelPlanPolicy,
      teamRoles: lcodeSubagentProfileOutcome.teamRoles,
      storageRoot,
      workingDirectory,
      workspaceIdentity,
    },
  );
  // 收集启用插件分发的只读内置工作流模板目录（如 lemon-workflow-plugin/templates），供 ListSavedWorkflows 发现。
  const workflowTemplateDirs = pluginOutcome.plugins
    .filter((plugin) => typeof plugin.rootPath === "string" && plugin.rootPath.length > 0)
    .map((plugin) => ({
      pluginName: plugin.name,
      dir: join(plugin.rootPath, "templates"),
    }));
  if (workflowTemplateDirs.length > 0) {
    runtimeConfig = { ...runtimeConfig, workflowTemplateDirs };
  }
  return {
    storageRoot,
    cliStorageRoot,
    modelIoDir,
    pluginOutcome,
    pluginRuntimeFeatures,
    ownsSessionStore,
    sessionStore,
    localSettingStore,
    projectID,
    configuredMcpServers,
    runtimeConfig,
    untrustedProjectMcpServers,
  };
}

export type PreparedAppConfiguration = Awaited<ReturnType<typeof prepareAppConfiguration>>;
