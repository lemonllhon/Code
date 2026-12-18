import { resolve } from "node:path";
import { createConfig, type ConfigResult } from "@lcode/adapters/config";
import {
  createNodeSkillAdapter,
  resolveSkillConflictPolicyFromConfig,
  type NodeSkillAdapter,
} from "@lcode/adapters/skills";
import type { PluginLoadOutcome, SkillPort } from "@lcode/contracts";
import type { AgentRuntimeConfig } from "@lcode/core";
import { collectDisabledPaths, collectManualPaths } from "../skill-command-overrides.js";
import { createConfigCliOverrides, resolveEffectiveConfigResult } from "./app-config-options.js";
import { collectDynamicWorkflowDisabledSkillPaths } from "./dynamic-workflow-gate.js";
import type { LCodeAppOptions } from "./types.js";

export function createAppSkillPort(input: {
  options: LCodeAppOptions;
  configResult: ConfigResult;
  pluginOutcome: PluginLoadOutcome;
  runtimeConfig: AgentRuntimeConfig;
}): SkillPort | undefined {
  const { options, configResult, pluginOutcome, runtimeConfig } = input;
  if (!configResult.config.features.skill || !configResult.config.skills.enabled) {
    return undefined;
  }
  if (options.skillPort) {
    return options.skillPort;
  }

  const workflowDisabledPaths =
    runtimeConfig.dynamicWorkflowEnabled === false
      ? collectDynamicWorkflowDisabledSkillPaths(pluginOutcome.skillRoots)
      : [];
  const defaultWorkingDirectory = resolve(runtimeConfig.workingDirectory ?? process.cwd());
  const cliOverrides = createConfigCliOverrides(options);
  let cachedSignature = "";
  let cachedAdapter: NodeSkillAdapter | undefined;

  // 根因：驻留会话与预热草稿过去在启动时一次性固化 skillOverrides 与 extraRoots，
  // 导致运行期切换技能模式（auto/manual/disabled）或新增根目录后必须重开会话/客户端。
  // 修复依据：每次发现或加载技能时热读最新 CLI config，配置签名未变时复用同一 Adapter 实例与插件清单缓存。
  const resolveAdapter = (workingDirectory: string): NodeSkillAdapter | undefined => {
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
      return undefined;
    }

    const extraRoots = liveConfigResult.config.skills.roots;
    const manualPaths = collectManualPaths(liveConfigResult.config.skillOverrides);
    const disabledPaths = [
      ...collectDisabledPaths(liveConfigResult.config.skillOverrides),
      ...workflowDisabledPaths,
    ];
    const conflictPolicy = resolveSkillConflictPolicyFromConfig(
      options.userConfigPath,
      options.env,
    );
    const signature = JSON.stringify([extraRoots, manualPaths, disabledPaths, conflictPolicy]);
    if (!cachedAdapter || cachedSignature !== signature) {
      cachedSignature = signature;
      cachedAdapter = createNodeSkillAdapter({
        extraRoots,
        extraResolvedRoots: pluginOutcome.skillRoots,
        manualPaths,
        disabledPaths,
        conflictPolicy,
      });
    }
    return cachedAdapter;
  };

  return {
    async discoverSkills(request, operationOptions) {
      const adapter = resolveAdapter(request.workingDirectory);
      if (!adapter) {
        return { skills: [], diagnostics: [], totalDiscovered: 0 };
      }
      return adapter.discoverSkills(request, operationOptions);
    },
    async loadSkill(request, operationOptions) {
      const adapter = resolveAdapter(request.workingDirectory);
      if (!adapter) {
        throw new Error(`Skill not found: ${request.name}`);
      }
      return adapter.loadSkill(request, operationOptions);
    },
  };
}
