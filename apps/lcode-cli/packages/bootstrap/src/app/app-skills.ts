import { resolve } from "node:path";
import { createConfig, type ConfigResult } from "@lcode/adapters/config";
import { getInstalledPluginInventoryRevision } from "@lcode/adapters/plugins";
import {
  createNodeSkillAdapter,
  resolveSkillConflictPolicyFromConfig,
  type NodeSkillAdapter,
} from "@lcode/adapters/skills";
import type { Logger, PluginLoadOutcome, SkillPort } from "@lcode/contracts";
import type { AgentRuntimeConfig } from "@lcode/core";
import {
  collectAutoPaths,
  collectDisabledPaths,
  collectManualPaths,
  collectOnDemandPaths,
} from "../skill-command-overrides.js";
import { createConfigCliOverrides, resolveEffectiveConfigResult } from "./app-config-options.js";
import { collectDynamicWorkflowDisabledSkillPaths } from "./dynamic-workflow-gate.js";
import { resolveLCodePlugins } from "./plugin-catalog.js";
import { resolvePluginContext } from "./plugin-management-context.js";
import type { LCodeAppOptions } from "./types.js";

export function createAppSkillPort(input: {
  options: LCodeAppOptions;
  configResult: ConfigResult;
  pluginOutcome: PluginLoadOutcome;
  runtimeConfig: AgentRuntimeConfig;
  logger?: Logger;
}): SkillPort | undefined {
  const { options, configResult, pluginOutcome, runtimeConfig, logger } = input;
  if (!configResult.config.features.skill || !configResult.config.skills.enabled) {
    return undefined;
  }
  if (options.skillPort) {
    return options.skillPort;
  }

  const defaultWorkingDirectory = resolve(runtimeConfig.workingDirectory ?? process.cwd());
  const workspaceIdentity =
    runtimeConfig.workspaceIdentity?.trim() ||
    runtimeConfig.memory?.workspaceIdentity?.trim() ||
    options.runtimeConfig?.workspaceIdentity?.trim() ||
    options.runtimeConfig?.memory?.workspaceIdentity;
  const cliOverrides = createConfigCliOverrides(options);
  // 仅看启动快照会让已停用插件继续命中，新安装也不能被按需搜索发现。
  // 复用同一插件发现入口，普通轮次只核对配置和安装记录版本，未变化时不重扫。
  const pluginContext = (result: ConfigResult) =>
    resolvePluginContext({
      configResult: result,
      pluginStorageRoot: options.pluginStorageRoot,
      workingDirectory: defaultWorkingDirectory,
    });
  let pluginRoots = pluginOutcome.skillRoots;
  let pluginSignature = pluginOutcome.plugins.some((plugin) => plugin.source === "cache")
    ? undefined
    : pluginRootSignature(pluginContext(configResult), "missing");
  const resolvePluginRoots = async (result: ConfigResult, force: boolean) => {
    if (!result.config.plugins.enabled) return { roots: [], refreshed: true };
    try {
      const context = pluginContext(result);
      const revision = await getInstalledPluginInventoryRevision(context.pluginStorageRoot);
      const signature = pluginRootSignature(context, revision);
      if (!force && pluginSignature === signature) {
        return { roots: pluginRoots, refreshed: false };
      }
      pluginRoots = resolveLCodePlugins({
        ...context,
        env: options.env,
        logger,
        officialPluginRoots: options.officialPluginRoots,
      }).skillRoots;
      pluginSignature = signature;
      return { roots: pluginRoots, refreshed: true };
    } catch {
      // 不能用上一次成功解析的根放行已停用插件，下次发现再试。
      pluginSignature = undefined;
      return { roots: [], refreshed: true };
    }
  };

  let cachedSignature = "";
  let cachedAdapter: NodeSkillAdapter | undefined;

  // 根因：驻留会话与预热草稿过去在启动时一次性固化 skillOverrides 与 extraRoots，
  // 导致运行期切换技能模式或新增根目录后必须重开会话/客户端。
  // 修复依据：每次发现或加载技能时热读最新 CLI config，配置签名未变时复用同一 Adapter 实例与插件清单缓存。
  const resolveAdapter = async (
    workingDirectory: string,
    force = false,
  ): Promise<{ adapter?: NodeSkillAdapter; refreshed: boolean }> => {
    let liveConfigResult = configResult;
    let invalidConfig = false;
    try {
      liveConfigResult = resolveEffectiveConfigResult(
        createConfig({
          env: options.env,
          projectConfigPath: options.projectConfigPath,
          workingDirectory: resolve(workingDirectory || defaultWorkingDirectory),
          workspaceIdentity,
          skipUserConfig: options.skipUserConfig,
          userConfigPath: options.userConfigPath,
          cliOverrides,
        }),
        options,
      );
    } catch {
      // 半写状态只保留个人和项目技能，不使用未经核对的旧插件根。
      invalidConfig = true;
    }

    if (!liveConfigResult.config.features.skill || !liveConfigResult.config.skills.enabled) {
      return { refreshed: false };
    }

    const { user, project } = liveConfigResult.sources;
    const { roots, refreshed } =
      invalidConfig ||
      [user, project].some((source) =>
        source.diagnostics.some((d) => d.code === "config_file_invalid"),
      )
        ? { roots: [], refreshed: true }
        : await resolvePluginRoots(liveConfigResult, force);
    const workflowDisabledPaths =
      runtimeConfig.dynamicWorkflowEnabled === false
        ? collectDynamicWorkflowDisabledSkillPaths(roots)
        : [];
    const extraRoots = liveConfigResult.config.skills.roots;
    const autoPaths = collectAutoPaths(liveConfigResult.config.skillOverrides);
    const onDemandPaths = collectOnDemandPaths(liveConfigResult.config.skillOverrides);
    const manualPaths = collectManualPaths(liveConfigResult.config.skillOverrides);
    const disabledPaths = [
      ...collectDisabledPaths(liveConfigResult.config.skillOverrides),
      ...workflowDisabledPaths,
    ];
    const conflictPolicy = resolveSkillConflictPolicyFromConfig(
      options.userConfigPath,
      options.env,
    );
    // 插件技能根路径纳入签名：未命中重解析改变根集合后适配器自动重建，只保留一条失效路径。
    const signature = JSON.stringify([
      extraRoots,
      autoPaths,
      manualPaths,
      onDemandPaths,
      disabledPaths,
      conflictPolicy,
      roots,
    ]);
    if (!cachedAdapter || cachedSignature !== signature) {
      cachedSignature = signature;
      cachedAdapter = createNodeSkillAdapter({
        workspaceIdentity,
        skipUserConfig: options.skipUserConfig,
        env: options.env,
        extraRoots,
        extraResolvedRoots: roots,
        autoPaths,
        manualPaths,
        onDemandPaths,
        disabledPaths,
        conflictPolicy,
      });
    }
    return { adapter: cachedAdapter, refreshed };
  };

  return {
    async discoverSkills(request, operationOptions) {
      const { adapter } = await resolveAdapter(request.workingDirectory);
      if (!adapter) {
        return { skills: [], diagnostics: [], totalDiscovered: 0 };
      }
      return adapter.discoverSkills(request, operationOptions);
    },
    async loadSkill(request, operationOptions) {
      const { adapter, refreshed } = await resolveAdapter(request.workingDirectory);
      if (!adapter) {
        throw new Error(`Skill not found: ${request.name}`);
      }
      try {
        return await adapter.loadSkill(request, operationOptions);
      } catch (error) {
        // 手动追加的目录可能没有安装记录。未命中且本次未刷新时至多重解析一次。
        if (!isSkillNotFoundError(error) || refreshed) throw error;
        const retried = await resolveAdapter(request.workingDirectory, true);
        if (!retried.adapter || retried.adapter === adapter) throw error;
        return await retried.adapter.loadSkill(request, operationOptions);
      }
    },
  };
}

function pluginRootSignature(
  { configResult, pluginStorageRoot }: ReturnType<typeof resolvePluginContext>,
  revision: string,
) {
  const { enabled, dirs, enabledPlugins, suppressedBuiltins } = configResult.config.plugins;
  return JSON.stringify([
    pluginStorageRoot,
    revision,
    enabled,
    dirs,
    enabledPlugins,
    suppressedBuiltins,
  ]);
}

function isSkillNotFoundError(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("Skill not found:");
}
