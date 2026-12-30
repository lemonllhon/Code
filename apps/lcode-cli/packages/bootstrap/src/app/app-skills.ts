import { resolve } from "node:path";
import { createConfig, type ConfigResult } from "@lcode/adapters/config";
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
} from "../skill-command-overrides.js";
import { createConfigCliOverrides, resolveEffectiveConfigResult } from "./app-config-options.js";
import { collectDynamicWorkflowDisabledSkillPaths } from "./dynamic-workflow-gate.js";
import { resolveLCodePlugins } from "./plugin-catalog.js";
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

  // 根因：驻留 agent 的插件技能根是启动快照；进程存活期间安装/升级的插件不会自动进入
  // 该快照，而命令与 CLI 技能列表每次调用都重解析插件，形成「命令可见、技能缺失」的
  // 不对称。端口持有一份可替换的内存副本，仅在 load 未命中时用与 CLI 实时解析相同的
  // 入口（resolveLCodePlugins）刷新；不落盘，不新增第二事实源。
  let currentPluginOutcome: PluginLoadOutcome = pluginOutcome;
  let workflowDisabledPaths =
    runtimeConfig.dynamicWorkflowEnabled === false
      ? collectDynamicWorkflowDisabledSkillPaths(currentPluginOutcome.skillRoots)
      : [];
  const defaultWorkingDirectory = resolve(runtimeConfig.workingDirectory ?? process.cwd());
  const cliOverrides = createConfigCliOverrides(options);
  let cachedSignature = "";
  let cachedAdapter: NodeSkillAdapter | undefined;

  // 根因：驻留会话与预热草稿过去在启动时一次性固化 skillOverrides 与 extraRoots，
  // 导致运行期切换技能模式（auto/manual/disabled）或新增根目录后必须重开会话/客户端。
  // 修复依据：每次发现或加载技能时热读最新 CLI config，配置签名未变时复用同一 Adapter 实例与插件清单缓存。
  const resolveAdapter = (
    workingDirectory: string,
  ): {
    adapter?: NodeSkillAdapter;
    liveConfigResult: ConfigResult;
  } => {
    let liveConfigResult = configResult;
    try {
      liveConfigResult = resolveEffectiveConfigResult(
        createConfig({
          env: options.env,
          projectConfigPath: options.projectConfigPath,
          workingDirectory: resolve(workingDirectory || defaultWorkingDirectory),
          workspaceIdentity: options.runtimeConfig?.memory?.workspaceIdentity,
          skipUserConfig: options.skipUserConfig,
          userConfigPath: options.userConfigPath,
          cliOverrides,
        }),
        options,
      );
    } catch {
      // 外部正在编辑配置文件出现瞬态半写状态时回退启动快照，避免驻留会话中断。
      liveConfigResult = configResult;
    }

    if (!liveConfigResult.config.features.skill || !liveConfigResult.config.skills.enabled) {
      return { liveConfigResult };
    }

    const extraRoots = liveConfigResult.config.skills.roots;
    const autoPaths = collectAutoPaths(liveConfigResult.config.skillOverrides);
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
      disabledPaths,
      conflictPolicy,
      currentPluginOutcome.skillRoots.map((root) => root.path),
    ]);
    if (!cachedAdapter || cachedSignature !== signature) {
      cachedSignature = signature;
      cachedAdapter = createNodeSkillAdapter({
        env: options.env,
        extraRoots,
        extraResolvedRoots: currentPluginOutcome.skillRoots,
        autoPaths,
        manualPaths,
        disabledPaths,
        conflictPolicy,
      });
    }
    return { adapter: cachedAdapter, liveConfigResult };
  };

  const refreshPluginOutcome = (liveConfigResult: ConfigResult): boolean => {
    try {
      const next = resolveLCodePlugins({
        configResult: liveConfigResult,
        env: options.env,
        logger,
        officialPluginRoots: options.officialPluginRoots,
        pluginStorageRoot: options.pluginStorageRoot,
        projectConfigPath: options.projectConfigPath,
        skipUserConfig: options.skipUserConfig,
        userConfigPath: options.userConfigPath,
        workingDirectory: defaultWorkingDirectory,
      });
      const previousRoots = currentPluginOutcome.skillRoots.map((root) => root.path).sort();
      const refreshedRoots = next.skillRoots.map((root) => root.path).sort();
      if (previousRoots.join("\u0000") === refreshedRoots.join("\u0000")) {
        return false;
      }
      currentPluginOutcome = next;
      if (runtimeConfig.dynamicWorkflowEnabled === false) {
        workflowDisabledPaths = collectDynamicWorkflowDisabledSkillPaths(next.skillRoots);
      }
      return true;
    } catch {
      // 重解析失败（配置或插件存储瞬态）时保持旧快照，由调用方按原逻辑抛出原始错误。
      return false;
    }
  };

  return {
    async discoverSkills(request, operationOptions) {
      const { adapter } = resolveAdapter(request.workingDirectory);
      if (!adapter) {
        return { skills: [], diagnostics: [], totalDiscovered: 0 };
      }
      return adapter.discoverSkills(request, operationOptions);
    },
    async loadSkill(request, operationOptions) {
      const { adapter, liveConfigResult } = resolveAdapter(request.workingDirectory);
      if (!adapter) {
        throw new Error(`Skill not found: ${request.name}`);
      }
      try {
        return await adapter.loadSkill(request, operationOptions);
      } catch (error) {
        // 根因：命令与 CLI 技能列表每次调用都重解析插件，而驻留 agent 的插件技能根是
        // 启动快照；插件在进程存活期间安装/升级后，旧快照里的版本化缓存路径可能已失效
        // 或被新版本替换，磁盘上存在的技能被解析成 "Skill not found"（startup-marks 记载
        // 的 official 插件默认启用名单修复属同类问题，但未覆盖技能根快照这条路径）。
        // 处理：未命中时用与 CLI 相同的入口（resolveLCodePlugins）重解析插件一次；根集合
        // 变化时经缓存签名作废适配器并重试一次；重解析失败或重试仍未命中时抛出原始错误，
        // 每次未命中至多重解析一次，不循环。
        if (!isSkillNotFoundError(error) || !refreshPluginOutcome(liveConfigResult)) {
          throw error;
        }
        const retried = resolveAdapter(request.workingDirectory);
        if (!retried.adapter) {
          throw error;
        }
        return await retried.adapter.loadSkill(request, operationOptions);
      }
    },
  };
}

function isSkillNotFoundError(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("Skill not found:");
}
