// 设置页插件管理薄服务实现——plugins/* 旧协议词的唯一 host 侧消费点。
// 插件安装/市场/启停的事实源在 lcode-cli 进程（读写 ~/.lcode 插件目录并热更新
// 运行态），host 无副本，故实现保持 agent 协议往返；收敛价值在 UI 层不再直触
// ILCodeAgentService，词表消费面从 UI 散点收拢到本文件一处。
import { LCODE_CUA_OFFICIAL_PLUGIN_ID } from "@lcode/shared";
import { createServiceLogger } from "#src/foundation/logger/serviceLogger.js";
import { scanExtensionDirectory } from "#src/domains/extensions/security/extensionSecurityScanner.js";
import type { ILCodeAgentService } from "#src/domains/session/agent-host/lcodeAgent.js";
import type { IPluginManagementService } from "./pluginManagement.js";

const logger = createServiceLogger("plugin-management");

async function enrichWithSecurityReport<T extends { installPath?: string; rootPath?: string }>(
  items: readonly T[],
): Promise<T[]> {
  return Promise.all(
    items.map(async (item) => {
      const targetDir = item.installPath ?? item.rootPath;
      if (!targetDir) return item;
      const report = await scanExtensionDirectory(targetDir, { mode: "plugin" }).catch(
        () => undefined,
      );
      return report && report.findings.length > 0 ? { ...item, securityReport: report } : item;
    }),
  );
}

interface PluginManagementServiceDependencies {
  lcodeAgentService: Pick<
    ILCodeAgentService,
    | "listPlugins"
    | "getPluginReferenceCatalog"
    | "resolveSuggestedPluginReference"
    | "onDynamicPluginOperationProgress"
    | "getPluginsOverview"
    | "addPluginMarketplace"
    | "removePluginMarketplace"
    | "updatePluginMarketplace"
    | "installPlugin"
    | "cancelPluginOperation"
    | "uninstallPlugin"
    | "updatePlugin"
    | "restoreBuiltinPlugin"
    | "configurePlugin"
    | "resetPluginConfig"
    | "validatePlugin"
    | "describePlugin"
    | "setPluginEnabled"
    | "disposeWorkspace"
  >;
}

export function createPluginManagementService(
  dependencies: PluginManagementServiceDependencies,
): IPluginManagementService {
  const agent = dependencies.lcodeAgentService;
  return {
    listPlugins: async (params) => {
      const result = await agent.listPlugins(params);
      return {
        ...result,
        plugins: await enrichWithSecurityReport(result.plugins),
      };
    },
    getPluginReferenceCatalog: (params) => agent.getPluginReferenceCatalog(params),
    resolveSuggestedPluginReference: (params) => agent.resolveSuggestedPluginReference(params),
    onDynamicPluginOperationProgress: (operationId) =>
      agent.onDynamicPluginOperationProgress(operationId),
    getPluginsOverview: async (params) => {
      const overview = await agent.getPluginsOverview(params);
      return {
        ...overview,
        installedPlugins: await enrichWithSecurityReport(overview.installedPlugins),
      };
    },
    addPluginMarketplace: (params) => agent.addPluginMarketplace(params),
    removePluginMarketplace: (params) => agent.removePluginMarketplace(params),
    updatePluginMarketplace: (params) => agent.updatePluginMarketplace(params),
    installPlugin: (params) => agent.installPlugin(params),
    cancelPluginOperation: (params) => agent.cancelPluginOperation(params),
    uninstallPlugin: (params) => agent.uninstallPlugin(params),
    updatePlugin: (params) => agent.updatePlugin(params),
    restoreBuiltinPlugin: (params) => agent.restoreBuiltinPlugin(params),
    configurePlugin: (params) => agent.configurePlugin(params),
    resetPluginConfig: (params) => agent.resetPluginConfig(params),
    validatePlugin: (params) => agent.validatePlugin(params),
    describePlugin: (params) => agent.describePlugin(params),
    setPluginEnabled: async (params) => {
      const result = await agent.setPluginEnabled(params);
      if (params.pluginId.trim().toLowerCase() !== LCODE_CUA_OFFICIAL_PLUGIN_ID) {
        return result;
      }

      try {
        // Computer Use 的 runtime feature 与 Helper tuple 都在 workspace Agent 启动时冻结。
        // 过去只落盘开关，预热过的 Agent 会继续沿用旧工具集；写入成功后精确推进该
        // workspace runtime，下一次请求才能按新配置重建，同时不触碰管理 lane 与 Helper owner。
        await agent.disposeWorkspace({
          workspacePath: params.workspacePath,
          ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
          ...(params.remoteSessionId ? { remoteSessionId: params.remoteSessionId } : {}),
        });
      } catch (error) {
        // 配置已由 Agent 持久化，且 dispose 会先移除旧 client、推进 generation 再清理进程。
        // 清理尾声失败不能把 UI 回滚成旧配置；保留成功事实并记录可诊断告警。
        logger.warn(
          undefined,
          "Computer Use toggle persisted but workspace cleanup reported an error",
          {
            enabled: params.enabled,
            error: error instanceof Error ? error.message : String(error),
          },
        );
      }
      return result;
    },
  };
}
