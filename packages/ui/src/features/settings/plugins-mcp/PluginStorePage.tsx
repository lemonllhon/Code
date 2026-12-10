/* eslint-disable max-lines -- 插件商店容器统一编排列表/详情、市场源对话框、卸载确认、试用跳转与技能刷新收尾，集中维护保证交互一致。 */
import { PluginAddMenu } from "./PluginAddMenu.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, Settings } from "lucide-react";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useServices } from "@/shared/hooks/useServices.js";
import { usePluginStoreOrder } from "@/features/settings/plugins-mcp/hooks/usePluginStoreOrder.js";
import { useLCodeSessionService } from "@/shared/hooks/useLCodeSessionService.js";
import { syncWorkspaceCapabilitiesAfterPluginChange } from "@/features/settings/remote-control/model/remotePluginSyncRefresh.js";
import { usePluginManagementStore } from "@/features/settings/plugins-mcp/store/pluginManagementStore.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import {
  getWorkspaceState,
  hasRunningWorkspaceTask,
} from "@/features/conversation/store/lcodeSessionStoreSelectors.js";
import type { CreateTaskRequest } from "@/features/app-shell/layout/types.js";
import { PluginStoreListView, type PluginStoreSegment } from "./PluginStoreListView.js";
import { PluginStoreDetailView } from "./PluginStoreDetailView.js";
import { PluginStoreDetailAdvanced } from "./PluginStoreDetailAdvanced.js";
import { PluginStoreDialogs } from "./PluginStoreDialogs.js";
import type { PluginStoreActions } from "./PluginStoreCard.js";
import {
  buildStoreItems,
  canUpdatePluginItem,
  isPluginUpdatePending,
  resolveItemDisplayName,
  resolvePluginDisplayName,
  type StorePluginItem,
} from "./pluginStoreListing.js";
import { LCODE_CUA_OFFICIAL_PLUGIN_ID, LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID } from "@lcode/shared";
import { usePluginUninstall } from "./usePluginUninstall.js";
import { claimMarketplaceAutoRefresh } from "./officialMarketplaceAutoRefresh.js";
import { consumePluginStoreOpenTarget } from "@/features/settings/plugins-mcp/model/pluginStoreNavigation.js";
import { SettingsBreadcrumbReporter } from "@/features/settings/shell/SettingsHeaderBreadcrumb.js";
import { buildPluginStoreTryMention, buildPluginStoreTryPrompt } from "./pluginStoreTryPrompt.js";

interface PluginStorePageProps {
  workspacePath?: string | null;
  workspaceIdentity?: string;
  onCreateTask?: (request?: CreateTaskRequest) => void;
  onManageInstalled: () => void;
}

type PluginStoreView = "store" | "detail";

export function PluginStorePage({
  workspacePath,
  workspaceIdentity,
  onCreateTask,
  onManageInstalled,
}: PluginStorePageProps) {
  const { intl, locale } = useLCodeIntl();
  const { order: storeOrder, refresh: refreshStoreOrder } = usePluginStoreOrder();
  const { commandsService, pluginManagementService, skillsService } = useServices();
  const lcodeSessionService = useLCodeSessionService(
    workspacePath ?? undefined,
    undefined,
    workspaceIdentity,
  );
  const {
    plugins,
    diagnostics: pluginDiagnostics,
    marketplaces,
    marketplaceAvailabilityKnown,
    availablePlugins,
    installedPlugins,
    restorableBuiltins,
    loading,
    workspacePath: loadedWorkspacePath,
    workspaceIdentity: loadedWorkspaceIdentity,
    error,
    operationId,
    describeCache,
    initialize,
    updateMarketplace,
    addMarketplace,
    removeMarketplace,
    installPlugin,
    describePlugin,
    updatePlugin,
    restoreBuiltin,
    setEnabled,
    togglingPluginId,
  } = usePluginManagementStore();
  const workspaceSessionBusy = useLCodeSessionStore((state) =>
    workspacePath
      ? hasRunningWorkspaceTask(getWorkspaceState(state, workspacePath, workspaceIdentity))
      : false,
  );

  const [view, setView] = useState<PluginStoreView>("store");
  const [detailPluginId, setDetailPluginId] = useState<string | null>(null);
  const [segment, setSegment] = useState<PluginStoreSegment>("public");
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [addSourceOpen, setAddSourceOpen] = useState(false);
  const [addMarketplaceError, setAddMarketplaceError] = useState<string | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<{
    item: StorePluginItem;
    workspaceKey: string;
    error: string | null;
  } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  // 返回列表页时恢复进入详情前的滚动位置（设置页 main 容器滚动）。
  const storeScrollTopRef = useRef(0);
  // StrictMode 会双调 useState 初始化函数；改为在 effect 中消费导航目标，避免 intent 被吞。
  const [initialNavigationTarget, setInitialNavigationTarget] =
    useState<ReturnType<typeof consumePluginStoreOpenTarget>>(null);
  const initialNavigationTargetRef = useRef<ReturnType<typeof consumePluginStoreOpenTarget>>(null);
  useEffect(() => {
    const consumed = consumePluginStoreOpenTarget();
    if (!consumed) return;
    initialNavigationTargetRef.current = consumed;
    setInitialNavigationTarget(consumed);
    if (consumed.intent === "add-marketplace") setAddSourceOpen(true);
  }, []);

  const normalizedWorkspaceIdentity = workspaceIdentity?.trim() || null;
  const workspaceKey = normalizedWorkspaceIdentity || workspacePath;
  const currentRemoval = pendingRemoval?.workspaceKey === workspaceKey ? pendingRemoval : null;

  useEffect(() => {
    if (!workspacePath) {
      return;
    }
    // Marketplace 只管理 Host User inventory；即使从 Workspace 当前窗口打开，也不能把
    // Workspace config 投影带入市场，否则会让项目配置看起来像安装 scope。
    void initialize({
      workspacePath,
      workspaceIdentity,
      configScope: "user",
      pluginService: pluginManagementService,
    });
  }, [initialize, pluginManagementService, workspaceIdentity, workspacePath]);

  // 无网络源的 builtin 只读本地目录，不触发订阅刷新；未来显式接入网络源后沿用现有节流。
  useEffect(() => {
    const official = marketplaces.find((item) => item.id === LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID);
    if (
      official &&
      official.source.source !== "builtin" &&
      claimMarketplaceAutoRefresh(LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID, official.lastUpdated)
    ) {
      void updateMarketplace(LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID, pluginManagementService);
    }
  }, [marketplaces, pluginManagementService, updateMarketplace]);

  const items = useMemo(
    () =>
      buildStoreItems({
        marketplaces,
        marketplaceAvailabilityKnown,
        availablePlugins,
        installedPlugins,
        plugins,
        restorableBuiltins,
      }),
    [
      availablePlugins,
      installedPlugins,
      marketplaceAvailabilityKnown,
      marketplaces,
      plugins,
      restorableBuiltins,
    ],
  );
  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const detailItem = detailPluginId ? (itemById.get(detailPluginId) ?? null) : null;
  // 插件自身 warning 诊断（如声明的技能路径扫描为空）：详情高级区展示，避免静默失败。
  const detailPluginInfo = detailItem?.info;
  const detailPluginWarnings = detailPluginInfo
    ? pluginDiagnostics.filter(
        (diagnostic) =>
          diagnostic.pluginId === detailPluginInfo.id && diagnostic.severity === "warning",
      )
    : [];

  // 详情页数据补齐：无运行时信息的条目（未安装候选）按需 describe，拿组件清单 + manifest 回退字段。
  useEffect(() => {
    if (view !== "detail" || !detailItem || detailItem.info) return;
    void describePlugin(
      detailItem.id,
      detailItem.name,
      detailItem.marketplace,
      pluginManagementService,
    );
  }, [describePlugin, detailItem, pluginManagementService, view]);

  // 详情条目消失（卸载可恢复内置后 restorable 记录被移除等）时回到列表，避免空详情。
  useEffect(() => {
    if (view === "detail" && detailPluginId && !itemById.has(detailPluginId)) {
      setView("store");
      setDetailPluginId(null);
    }
  }, [detailPluginId, itemById, view]);

  const scrollContainer = (): HTMLElement | null => rootRef.current?.closest("main") ?? null;

  const openDetail = useCallback((pluginId: string) => {
    storeScrollTopRef.current =
      (rootRef.current?.closest("main") as HTMLElement | null)?.scrollTop ?? 0;
    setDetailPluginId(pluginId);
    setView("detail");
    requestAnimationFrame(() => {
      const main = rootRef.current?.closest("main");
      if (main) main.scrollTop = 0;
    });
  }, []);

  useEffect(() => {
    const target = initialNavigationTargetRef.current;
    if (
      !target?.pluginId ||
      loading ||
      loadedWorkspacePath !== workspacePath ||
      loadedWorkspaceIdentity !== normalizedWorkspaceIdentity
    ) {
      return;
    }
    initialNavigationTargetRef.current = null;
    if (itemById.has(target.pluginId)) {
      openDetail(target.pluginId);
      return;
    }
    // 刷新后候选仍不存在时保留 stable ID 搜索，让用户看到明确的空结果而不是错误详情。
    setView("store");
    setQuery(target.pluginId);
  }, [
    initialNavigationTarget,
    itemById,
    loadedWorkspaceIdentity,
    loadedWorkspacePath,
    loading,
    normalizedWorkspaceIdentity,
    openDetail,
    workspacePath,
  ]);

  const backToStore = useCallback(() => {
    setView("store");
    setDetailPluginId(null);
    requestAnimationFrame(() => {
      const main = scrollContainer();
      if (main) main.scrollTop = storeScrollTopRef.current;
    });
  }, []);

  // 顶栏刷新 = 真网络更新：updateMarketplace(null) 重拉全部市场 manifest（含 CDN 与 git 源，
  // 操作内部完成后会重载概览），随后按更新徽标数量给完成提示。只做本地重载时，
  // 用户点了刷新看不到 CDN 新插件（与规格「刷新→update(null)」不符）。
  const handleRefresh = async () => {
    void refreshStoreOrder(true);
    setRefreshing(true);
    try {
      await handleCheckForUpdates();
    } finally {
      setRefreshing(false);
    }
  };

  // 插件变更后同步失效草稿、刷新技能与斜杠命令。
  const refreshAfterPluginChange = useCallback(
    () =>
      syncWorkspaceCapabilitiesAfterPluginChange({
        commandsService,
        lcodeSessionService,
        reason: "settings-plugin-enabled",
        skillsService,
        workspaceIdentity: normalizedWorkspaceIdentity,
        workspacePath,
      }),
    [
      commandsService,
      lcodeSessionService,
      normalizedWorkspaceIdentity,
      skillsService,
      workspacePath,
    ],
  );

  const uninstall = usePluginUninstall({
    pluginService: pluginManagementService,
    installedPlugins,
    plugins,
    operationId,
    onAfterUninstall: async () => {
      await refreshAfterPluginChange();
    },
  });

  const handleSetEnabled = useCallback(
    async (pluginId: string, enabled: boolean) => {
      if (pluginId === LCODE_CUA_OFFICIAL_PLUGIN_ID && workspaceSessionBusy) {
        toast(intl.formatMessage({ id: "chat.toolbar.computerUse.tooltip.sessionBusy" }), {
          variant: "warning",
        });
        return;
      }
      const succeeded = await setEnabled(pluginId, enabled, pluginManagementService, "user");
      if (!succeeded) {
        toast(
          usePluginManagementStore.getState().error ??
            intl.formatMessage({ id: "settings.plugins.toggle.failed" }, { plugin: pluginId }),
          { variant: "warning" },
        );
        return;
      }
      await refreshAfterPluginChange();
    },
    [intl, pluginManagementService, refreshAfterPluginChange, setEnabled, workspaceSessionBusy],
  );

  const handleInstall = useCallback(
    async (item: StorePluginItem) => {
      if (item.restorable) {
        await restoreBuiltin(item.id, pluginManagementService);
      } else {
        await installPlugin(item.name, item.marketplace, pluginManagementService, "user");
      }
      // 安装/恢复会引入新技能与命令，与启停/卸载一样做一次收尾刷新。
      await refreshAfterPluginChange();
    },
    [installPlugin, pluginManagementService, refreshAfterPluginChange, restoreBuiltin],
  );

  const handleUpdatePlugin = useCallback(
    async (pluginId: string) => {
      await updatePlugin(pluginId, pluginManagementService);
      if (usePluginManagementStore.getState().error) {
        return;
      }
      // 升级会同时替换 Skill、Command 与 MCP 定义；旧入口只刷新商店列表，
      // 已预热的草稿 session 继续携带旧版本甚至空能力，导致“升级成功”后新会话仍不可用。
      await refreshAfterPluginChange();
    },
    [pluginManagementService, refreshAfterPluginChange, updatePlugin],
  );

  const handleCheckForUpdates = useCallback(async () => {
    const succeeded = await updateMarketplace(null, pluginManagementService);
    if (!succeeded) {
      const message = usePluginManagementStore.getState().error;
      if (message) {
        toast(message);
      }
      return;
    }
    const pendingCount = usePluginManagementStore
      .getState()
      .installedPlugins.filter((item) => isPluginUpdatePending(item.updateStatus)).length;
    if (pendingCount > 0) {
      toast(
        intl.formatMessage(
          { id: "settings.plugins.checkForUpdates.found" },
          { count: String(pendingCount) },
        ),
      );
      return;
    }
    toast(intl.formatMessage({ id: "settings.plugins.checkForUpdates.none" }));
  }, [intl, pluginManagementService, updateMarketplace]);

  const handleAddMarketplace = useCallback(
    async (source: string) => {
      const succeeded = await addMarketplace(source, pluginManagementService);
      // 添加市场源的错误要和提交入口同层展示；否则全局错误条会被 Dialog 遮罩压到下面。
      setAddMarketplaceError(
        succeeded ? null : (usePluginManagementStore.getState().error ?? null),
      );
      // 搜索结果优先于分段，保留旧搜索词会让用户看不到已重新添加的条目。
      if (succeeded) {
        setQuery("");
        setSegment("personal");
      }
      return succeeded;
    },
    [addMarketplace, pluginManagementService],
  );

  const handleUsePrompt = useCallback(
    (item: StorePluginItem, prompt: string) => {
      // 未安装时点提示词先引导安装，不新建会话。
      if (!item.installed) {
        void handleInstall(item);
        return;
      }
      if (!workspacePath || !onCreateTask) {
        return;
      }
      // 原入口绕过 Root 的标准新建任务编排，只写 session store，
      // Settings 遮罩不会退出，composer remount 还可能覆盖预填。现在统一委托 Root，
      // 同时复用 @ Picker 的 canonical Plugin 链接，不新增第二套引用语义。
      onCreateTask({
        initialPrompt: buildPluginStoreTryPrompt({ item, locale, prompt }),
        initialPromptMention: buildPluginStoreTryMention({ item, locale }),
      });
    },
    [handleInstall, locale, onCreateTask, workspacePath],
  );

  const requestCatalogRemoval = useCallback(
    (item: StorePluginItem) => {
      if (!workspaceKey || workspaceKey !== (loadedWorkspaceIdentity || loadedWorkspacePath))
        return;
      setPendingRemoval({ item, workspaceKey, error: null });
    },
    [loadedWorkspaceIdentity, loadedWorkspacePath, workspaceKey],
  );

  const confirmCatalogRemoval = async () => {
    if (!currentRemoval) return;
    const state = usePluginManagementStore.getState();
    if (
      state.operationId !== null ||
      (state.workspaceIdentity || state.workspacePath) !== currentRemoval.workspaceKey
    )
      return;
    const { item } = currentRemoval;
    const succeeded = await removeMarketplace(item.marketplace, pluginManagementService, item.name);
    const removalError = usePluginManagementStore.getState().error;
    setPendingRemoval((current) => {
      if (current !== currentRemoval) return current;
      return succeeded ? null : { ...currentRemoval, error: removalError };
    });
  };

  const actions: PluginStoreActions = useMemo(
    () => ({
      onOpenDetail: openDetail,
      onInstall: (item) => void handleInstall(item),
      onUninstall: uninstall.requestUninstall,
      onRemoveFromCatalog: requestCatalogRemoval,
      // 独立商店漏传启停回调时，共用菜单会隐藏停用项；复用原 store 写入及 pending 状态。
      onSetEnabled: (pluginId, enabled) => void handleSetEnabled(pluginId, enabled),
      onUpdate: (pluginId) => void handleUpdatePlugin(pluginId),
      operationId,
      togglingPluginId,
    }),
    [
      handleInstall,
      handleSetEnabled,
      handleUpdatePlugin,
      openDetail,
      operationId,
      requestCatalogRemoval,
      togglingPluginId,
      uninstall.requestUninstall,
    ],
  );

  if (!workspacePath) {
    return (
      <div className="rounded-lg border border-border bg-card px-3 py-2 text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: "settings.plugins.noWorkspace" })}
      </div>
    );
  }

  const detailUpdatePending = canUpdatePluginItem(detailItem);

  return (
    <div ref={rootRef} className="space-y-5" data-testid="plugin-store-root" data-view={view}>
      <SettingsBreadcrumbReporter
        items={
          view === "detail" && detailItem
            ? [{ label: resolveItemDisplayName(detailItem, locale) }]
            : []
        }
        onSectionSelect={backToStore}
      />
      {view === "store" ? (
        <h1
          data-testid="plugin-store-title"
          className="text-ui-xl font-semibold tracking-tight text-foreground"
        >
          {intl.formatMessage({ id: "workspace.openPluginsSettings" })}
        </h1>
      ) : null}
      {view === "store" ? (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="min-w-0 flex-1 text-ui-base leading-6 text-foreground-subtle">
            {intl.formatMessage({ id: "settings.plugins.store.subtitle" })}
          </p>
          {/* 顶栏动作：刷新 / 市场源管理（齿轮）/ 新建市场源。 */}
          <div className="flex shrink-0 items-center gap-2">
            <ControlHintTooltip
              title={
                refreshing
                  ? intl.formatMessage({ id: "settings.plugins.refreshing" })
                  : intl.formatMessage({ id: "settings.plugins.refresh" })
              }
            >
              <Button
                type="button"
                data-testid="plugin-store-refresh"
                variant="outline"
                size="icon-lg"
                aria-label={
                  refreshing
                    ? intl.formatMessage({ id: "settings.plugins.refreshing" })
                    : intl.formatMessage({ id: "settings.plugins.refresh" })
                }
                onClick={() => void handleRefresh()}
                disabled={refreshing}
              >
                <RefreshCw
                  className={refreshing ? "size-3.5 animate-spin" : "size-3.5"}
                  aria-hidden="true"
                />
              </Button>
            </ControlHintTooltip>
            <ControlHintTooltip
              title={intl.formatMessage({ id: "settings.plugins.store.sources.title" })}
            >
              <Button
                type="button"
                data-testid="plugin-store-sources-open"
                variant="outline"
                size="icon-lg"
                aria-label={intl.formatMessage({ id: "settings.plugins.store.sources.title" })}
                onClick={() => setSourcesOpen(true)}
              >
                <Settings className="size-3.5" aria-hidden="true" />
              </Button>
            </ControlHintTooltip>
            <PluginAddMenu
              testId="plugin-store-create"
              onCreateTask={onCreateTask}
              onAddMarketplace={() => {
                setAddMarketplaceError(null);
                setAddSourceOpen(true);
              }}
            />
          </div>
        </div>
      ) : null}

      {error && !addSourceOpen && !currentRemoval ? (
        <div
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive"
          data-testid="plugin-store-error"
        >
          {error}
        </div>
      ) : null}

      {view === "detail" && detailItem ? (
        <PluginStoreDetailView
          item={detailItem}
          actions={actions}
          describeEntry={describeCache[detailItem.id]}
          onRetryDescribe={() =>
            void describePlugin(
              detailItem.id,
              detailItem.name,
              detailItem.marketplace,
              pluginManagementService,
              true,
            )
          }
          onUsePrompt={handleUsePrompt}
          advanced={
            detailItem.info ? (
              <PluginStoreDetailAdvanced
                detailItem={detailItem}
                info={detailItem.info}
                updatePending={detailUpdatePending}
                warnings={detailPluginWarnings}
                operationId={operationId}
                onUpdatePlugin={(pluginId) => void handleUpdatePlugin(pluginId)}
              />
            ) : undefined
          }
        />
      ) : (
        <PluginStoreListView
          order={storeOrder}
          items={items}
          marketplaces={marketplaces}
          actions={actions}
          loading={loading || (operationId?.startsWith("marketplace:update:") ?? false)}
          query={query}
          onQueryChange={setQuery}
          segment={segment}
          onSegmentChange={setSegment}
          onOpenManage={onManageInstalled}
        />
      )}

      <PluginStoreDialogs
        uninstallOpen={uninstall.pendingPlugin !== null}
        uninstallPluginName={
          uninstall.pendingPlugin
            ? resolvePluginDisplayName(
                itemById.get(uninstall.pendingPlugin.id) ?? { name: uninstall.pendingPlugin.name },
                locale,
              )
            : ""
        }
        uninstalling={uninstall.uninstalling}
        onCancelUninstall={uninstall.cancelUninstall}
        onConfirmUninstall={() => void uninstall.confirmUninstall()}
        removalPluginName={
          currentRemoval ? resolveItemDisplayName(currentRemoval.item, locale) : null
        }
        removalError={currentRemoval?.error ?? null}
        onCancelRemoval={() => setPendingRemoval(null)}
        onConfirmRemoval={() => void confirmCatalogRemoval()}
        sourcesOpen={sourcesOpen}
        onSourcesOpenChange={setSourcesOpen}
        marketplaces={marketplaces}
        onUpdateMarketplace={(marketplace) =>
          void updateMarketplace(marketplace, pluginManagementService)
        }
        onRemoveMarketplace={(marketplace) =>
          void removeMarketplace(marketplace, pluginManagementService)
        }
        addSourceOpen={addSourceOpen}
        onAddSourceOpenChange={(open) => {
          if (!open) setAddMarketplaceError(null);
          setAddSourceOpen(open);
        }}
        onAddMarketplace={handleAddMarketplace}
        onClearAddError={() => setAddMarketplaceError(null)}
        addMarketplaceError={addMarketplaceError}
        isRemoteTarget={Boolean(normalizedWorkspaceIdentity)}
        operationId={operationId}
      />
    </div>
  );
}
