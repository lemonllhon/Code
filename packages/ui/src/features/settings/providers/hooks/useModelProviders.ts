import { useState, useCallback, useMemo, useRef } from "react";
import type { ProviderSettingsFormProvider } from "@/features/settings/providers/model/providerSettingsFormTypes.js";
import type { ModelConnectivityResult } from "@lcode/shared";
import { normalizeProviderAuthChannelId } from "@lcode/shared/provider-auth-identity";
import type {
  IProviderAccountService,
  IProviderSettingsService,
  ProviderSettingsView,
} from "@lcode/services";
import { useServices } from "@/shared/hooks/useServices.js";
import { logger } from "@/shared/lib/logger.js";
import { useProviderSettingsServiceView } from "./useProviderSettingsView.js";
import { invalidateApiProviderQuota, publishOAuthAccountView } from "./providerQuotaCache.js";
import {
  projectProviderSettingsViewToFormProviders,
  resolveProviderSettingsFormProviders,
  resolveProviderOrdering,
} from "@/features/settings/providers/model/providerSettingsFormProjection.js";
import { persistProviderDisplayOrder } from "@/features/settings/providers/model/providerDisplayOrderPersistence.js";
import { persistPersonalProviderDeletion } from "@/features/settings/providers/model/providerPersonalPersistence.js";
import { persistPersonalProvider } from "@/features/settings/providers/model/providerPersonalSave.js";
import type { ProviderOrderView } from "@/features/settings/providers/model/modelProviderOrdering.js";
import { probeProviderApiKeys, type ProviderApiKeyProbeRunOptions } from "./providerApiKeyProbe.js";

export type ModelConnectivityOptions = Pick<
  Parameters<IProviderSettingsService["testModelConnectivity"]>[0],
  "mode" | "outputTokens" | "outputTokenOperationId"
>;

export type TestProviderModelConnectivity = (
  providerId: string,
  modelId: string,
  options?: ModelConnectivityOptions,
) => Promise<ModelConnectivityResult>;

async function removeOAuthChannelAccounts(service: IProviderAccountService, channelId: string) {
  const canonicalChannelId = normalizeProviderAuthChannelId(channelId);
  if (service.removeChannelAccounts) {
    try {
      return await service.removeChannelAccounts(canonicalChannelId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 兼容尚未支持 removeChannelAccounts 的旧版远端宿主，仅对 Method not found 降级为逐账号删除。
      if (!message.includes("Method not found: removeChannelAccounts")) throw error;
    }
  }
  let latestView = await service.getView();
  const targetIds = latestView.accounts
    .filter((account) => normalizeProviderAuthChannelId(account.channelId) === canonicalChannelId)
    .map((account) => account.connectionId);
  for (const connectionId of targetIds) {
    latestView = await service.removeAccount(connectionId);
  }
  return latestView;
}

export function useModelProviders(target: {
  workspacePath: string;
  workspaceIdentity?: string;
  /** 本地 Provider Settings 的连通性测试使用的本地 cwd；不复用远程激活路径。 */
  connectivityWorkspacePath?: string;
  /** 远程激活时没有本地 cwd 必须 fail-closed，不能回退到远程 workspacePath。 */
  connectivityWorkspaceRequired?: boolean;
  /** 没有本地 workspace 时展示给用户的本地化错误文案。 */
  connectivityUnavailableMessage?: string;
}) {
  const { providerSettingsService, providerAccountService, settingService } = useServices();
  const providerSettingsRead = useProviderSettingsServiceView(providerSettingsService);
  const providerSettingsView =
    providerSettingsRead.state.status === "ready" ? providerSettingsRead.state.view : null;
  const effectiveModelProviders = useMemo(
    () =>
      resolveProviderSettingsFormProviders({
        view: providerSettingsView,
      }),
    [providerSettingsView],
  );
  const providerOrdering = useMemo(
    () =>
      resolveProviderOrdering({
        view: providerSettingsView,
        providers: effectiveModelProviders,
      }),
    [effectiveModelProviders, providerSettingsView],
  );
  const commitProviderSettingsView = useCallback(
    (view: ProviderSettingsView): void => {
      // 远端 mutation 的返回值是目标 Environment 已刷新后的权威 View，
      // 只依赖 onDidChange 会在 attachment 换代/事件丢失时留下删除前的 UI 快照。
      // 统一在 Hook 边界提交返回 View，仍由 useProviderSettingsServiceView 做 Service/revision 守卫。
      providerSettingsRead.commit(view);
    },
    [providerSettingsRead.commit],
  );
  const [refreshing, setRefreshing] = useState(false);
  const latestRefreshTokenRef = useRef(0);

  const refresh = useCallback(async () => {
    const refreshToken = latestRefreshTokenRef.current + 1;
    latestRefreshTokenRef.current = refreshToken;
    setRefreshing(true);
    try {
      const view = await providerSettingsService.refresh("settings-manual");
      commitProviderSettingsView(view);
    } catch (err) {
      logger.error("[useModelProviders] 加载模型供应商失败", err);
    } finally {
      // 用户连续触发刷新时，旧请求可能先返回。
      // 若不做 token 守卫，旧请求 finally 会把 refreshing 提前置 false，导致标题 loading 提示闪灭。
      if (refreshToken === latestRefreshTokenRef.current) {
        setRefreshing(false);
      }
    }
  }, [commitProviderSettingsView, providerSettingsService]);

  const saveProvider = useCallback(
    async (provider: ProviderSettingsFormProvider) => {
      // 新建 Provider 尚未进入 Registry，自然也不会出现在当前 Settings View。
      // 保存边界允许缺少继承层，并直接从新建表单构造完整配置。
      const savedView = await persistPersonalProvider({ provider, providerSettingsService });
      commitProviderSettingsView(savedView);
      return projectProviderSettingsViewToFormProviders(savedView);
    },
    [commitProviderSettingsView, providerSettingsService],
  );

  const createPersonalProvider = useCallback(
    async (input?: Parameters<typeof providerSettingsService.createPersonalProvider>[0]) => {
      const created = await providerSettingsService.createPersonalProvider(input);
      commitProviderSettingsView(created.view);
      return created;
    },
    [commitProviderSettingsView, providerSettingsService],
  );

  const addPersonalModel = useCallback(
    (
      providerId: string,
      modelId: string,
      config: ProviderSettingsFormProvider["models"][number]["personalConfig"],
      useRecommendedConfig?: boolean,
    ) =>
      providerSettingsService
        .addPersonalModel(providerId, modelId, config, useRecommendedConfig)
        .then((view) => {
          commitProviderSettingsView(view);
          return view;
        }),
    [commitProviderSettingsView, providerSettingsService],
  );

  const savePersonalModelDraft = useCallback(
    async (input: Parameters<typeof providerSettingsService.savePersonalModelDraft>[0]) => {
      const view = await providerSettingsService.savePersonalModelDraft(input);
      commitProviderSettingsView(view);
      return view;
    },
    [commitProviderSettingsView, providerSettingsService],
  );

  const setPersonalModelEnabled = useCallback(
    async (
      providerId: string,
      modelId: string,
      enabled: boolean,
      serviceTiers?: readonly string[],
    ) => {
      const view = await providerSettingsService.setPersonalModelEnabled(
        providerId,
        modelId,
        enabled,
        serviceTiers,
      );
      commitProviderSettingsView(view);
      return view;
    },
    [commitProviderSettingsView, providerSettingsService],
  );

  const deletePersonalModel = useCallback(
    async (providerId: string, modelId: string) => {
      const view = await providerSettingsService.deletePersonalModel(providerId, modelId);
      commitProviderSettingsView(view);
      return view;
    },
    [commitProviderSettingsView, providerSettingsService],
  );

  const deleteProvider = useCallback(
    async (id: string) => {
      const targetProvider = effectiveModelProviders.find((item) => item.providerId === id);
      const oauthChannelId =
        targetProvider?.config.access?.type === "oauth-account"
          ? normalizeProviderAuthChannelId(targetProvider.config.access.channelId)
          : id.startsWith("oauth:")
            ? normalizeProviderAuthChannelId(id.slice("oauth:".length))
            : undefined;
      if (oauthChannelId) {
        // 根因：OAuth 供应商由账号池驱动；仅删除 personal config 不会移除凭据库账号，供应商会立刻重新出现。
        // 修复依据：先通过账号服务原子移除该渠道全部账号，再幂等清理 personal config 与执行策略。
        if (!providerAccountService) {
          throw new Error("OAuth account service unavailable");
        }
        const nextAccountView = await removeOAuthChannelAccounts(
          providerAccountService,
          oauthChannelId,
        );
        publishOAuthAccountView(providerAccountService, nextAccountView);
      }
      const view = await persistPersonalProviderDeletion({
        providerId: id,
        providerSettingsService,
      });
      commitProviderSettingsView(view);
      invalidateApiProviderQuota(providerSettingsService, id);
      // 删除供应商后其上下文/脱敏覆盖立即失效；经原设置写队列清理，避免遗留死数据。
      try {
        const settings = await settingService.get();
        if (settings.providerExecutionPolicy?.providers?.[id]) {
          await settingService.update({
            providerExecutionPolicy: { providers: { [id]: {} } },
          });
        }
      } catch (error) {
        // 清理失败不阻塞删除：覆盖只是不再参与解析的死数据，留告警排查。
        logger.warn("[useModelProviders] 清理已删除供应商的策略覆盖失败", error);
      }
    },
    [
      commitProviderSettingsView,
      effectiveModelProviders,
      providerAccountService,
      providerSettingsService,
      settingService,
    ],
  );

  const reorderProviderModels = useCallback(
    async (providerId: string, modelIds: readonly string[]) => {
      const view = await providerSettingsService.reorderPersonalModels(providerId, modelIds);
      commitProviderSettingsView(view);
    },
    [commitProviderSettingsView, providerSettingsService],
  );

  const saveDisplayOrder = useCallback(
    async (state: ProviderOrderView) => {
      const normalizedState: ProviderOrderView = {
        providerIds: [...new Set(state.providerIds.map((id) => id.trim()).filter(Boolean))],
      };
      try {
        const view = await persistProviderDisplayOrder({
          state: normalizedState,
          providerSettingsService,
        });
        commitProviderSettingsView(view);
      } catch (err) {
        logger.warn("[useModelProviders] 保存 Personal Provider 顺序失败", err);
        throw err;
      }
    },
    [commitProviderSettingsView, providerSettingsService],
  );

  const testModelConnectivity = useCallback(
    async (
      providerId: string,
      modelId: string,
      options?: ModelConnectivityOptions,
    ): Promise<ModelConnectivityResult> => {
      const connectivityWorkspacePath = target.connectivityWorkspacePath?.trim();
      if (
        options?.outputTokens !== "catalog" &&
        options?.outputTokens !== "cancel" &&
        !connectivityWorkspacePath &&
        (target.connectivityWorkspaceRequired || target.workspaceIdentity?.trim())
      ) {
        return {
          success: false,
          error: {
            message:
              target.connectivityUnavailableMessage ??
              "A local workspace is unavailable for connectivity testing.",
          },
        };
      }
      return providerSettingsService.testModelConnectivity({
        workspacePath: connectivityWorkspacePath || target.workspacePath,
        providerId,
        modelId,
        ...(options?.mode ? { mode: options.mode } : {}),
        ...(options?.outputTokens ? { outputTokens: options.outputTokens } : {}),
        ...(options?.outputTokenOperationId
          ? { outputTokenOperationId: options.outputTokenOperationId }
          : {}),
      });
    },
    [
      providerSettingsService,
      target.connectivityUnavailableMessage,
      target.connectivityWorkspacePath,
      target.connectivityWorkspaceRequired,
      target.workspacePath,
      target.workspaceIdentity,
    ],
  );

  const listRemoteModels = useCallback(
    (providerId: string) => providerSettingsService.listRemoteModels(providerId),
    [providerSettingsService],
  );

  const probeApiKeys = useCallback(
    (providerId: string, keyIds?: readonly string[], options?: ProviderApiKeyProbeRunOptions) =>
      probeProviderApiKeys(providerSettingsService, providerId, keyIds, options),
    [providerSettingsService],
  );

  return {
    modelProviders: effectiveModelProviders,
    providerTemplates: providerSettingsView?.providerTemplates ?? [],
    displayOrder: providerOrdering.displayOrder,
    reorderableProviderIds: providerOrdering.reorderableProviderIds,
    loading: providerSettingsRead.state.status === "loading",
    loadError:
      providerSettingsRead.state.status === "error" ? providerSettingsRead.state.error : null,
    reload: providerSettingsRead.reload,
    refreshing,
    refresh,
    saveProvider,
    createPersonalProvider,
    addPersonalModel,
    savePersonalModelDraft,
    setPersonalModelEnabled,
    deletePersonalModel,
    deleteProvider,
    reorderProviderModels,
    saveDisplayOrder,
    testModelConnectivity,
    listRemoteModels,
    probeApiKeys,
    providerSettingsView,
  };
}
