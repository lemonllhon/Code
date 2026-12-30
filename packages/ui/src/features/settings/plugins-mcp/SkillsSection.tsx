/* eslint-disable max-lines -- 技能管理面板需共享筛选、安装与开关交互状态，集中维护更便于一致性 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Trash2, UploadCloud, WandSparkles } from "lucide-react";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { TooltipButton } from "@/components/controls/TooltipButton.js";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog.js";
import { SkillUsageModeSelect } from "./SkillUsageModeSelect.js";
import type {
  LCodeProvider,
  SkillCategoryState,
  SkillDiagnostic,
  SkillDiagnosticCode,
  SkillSummary,
  SkillUsageMode,
  SkillWatchTarget,
  SkillsCapability,
  RemoteTarget,
} from "@lcode/shared";
import { LCODE_AGENT_PROVIDER, LCODE_SKILL_CREATOR_ID, resolveSkillUsageMode } from "@lcode/shared";
import type { CreateTaskRequest } from "@/features/app-shell/layout/types.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { toast } from "@/components/ui/toast.js";
import { usePlatform } from "@/shared/hooks/usePlatform.js";
import {
  useBaseWorkspaceServices,
  useWorkspaceServicesResolution,
} from "@/shared/hooks/useWorkspaceServices.js";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import { buildSkillMentionMarkdown } from "@/features/composer/mentions/mentionMarkdown.js";
import { resolveSkillDisplayDescription } from "@/features/settings/plugins-mcp/model/builtinSkillI18n.js";
import {
  formatSkillPublishedAt,
  SkillDetailField,
  SkillPathDetailField,
  SkillsDiagnosticsBanner,
} from "./SkillDetailFields.js";
import { ExtensionSecurityBadge, ExtensionSecurityReportPanel } from "./ExtensionSecurityReport.js";
import { SkillRoiBadge, SkillRoiSummaryBanner } from "./SkillRoiBanner.js";
import { useSkillsAutoRefresh } from "./hooks/useSkillsAutoRefresh.js";
import { filterSkillsForProvider } from "@/features/settings/plugins-mcp/model/skillSourceFilter.js";
import { invalidateDeferredDraftSessionForSkillChange } from "@/features/settings/plugins-mcp/model/lcodeDraftSkillInvalidation.js";
import { PluginStoreAvatar } from "./PluginStoreAvatar.js";
import { SettingsResourceHeaderActions } from "@/features/settings/shell/SettingsResourceHeaderActions.js";
import { skillCreatorTarget } from "./model/skillCreatorTarget.js";
import { SkillLibrary } from "./SkillLibrary.js";
import { SkillCategoryMenu } from "./SkillCategoryMenu.js";
import { SkillCreateDialog } from "./SkillCreateDialog.js";
import { SkillCategoryManager } from "./SkillCategoryManager.js";
import { projectSkillLibrary } from "./model/skillCategories.js";
import { useSkillCategoryActions } from "./hooks/useSkillCategoryActions.js";
import { SettingsBreadcrumbReporter } from "@/features/settings/shell/SettingsHeaderBreadcrumb.js";
import { PluginLoadingState } from "./PluginInstallEmptyState.js";
import {
  resolvePluginDisplayName,
  resolveUniquePluginListingByName,
} from "./pluginStoreListing.js";
import { SkillsImportDialog } from "@/features/settings/prompts-memory/ExternalAgentImportDialog.js";
import { formatRemoteSkillSyncTarget } from "@/features/settings/remote-control/RemoteSkillSyncDialog.js";
import {
  RemoteSyncDialogs,
  shouldShowRemoteSyncActions,
} from "@/features/settings/remote-control/RemoteSyncActions.js";
import { refreshSharedSkillStoreForWorkspace } from "@/features/settings/plugins-mcp/model/skillStoreRefresh.js";
import { usePluginManagementStore } from "@/features/settings/plugins-mcp/store/pluginManagementStore.js";
import { selectPluginsForScope, selectSkillsForScope } from "./pluginCapabilityProjection.js";

function getWorkspaceBasename(workspacePath: string | null): string {
  if (!workspacePath) return "";
  return workspacePath.split(/[\\/]/u).filter(Boolean).at(-1) ?? workspacePath;
}

interface SkillsSectionProps {
  workspacePath?: string | null;
  workspaceIdentity?: string;
  localProjectId?: string;
  remoteSessionId?: string;
  remoteTarget?: RemoteTarget;
  scopeFilter: "user" | "workspace";
  searchQuery: string;
  onVisibleCountChange?: (count: number) => void;
  onCreateTask?: (request?: CreateTaskRequest) => void;
  onDetailOpenChange?: (open: boolean) => void;
  onOpenPluginStore?: () => void;
  showMarketplaceBreadcrumb?: boolean;
  reportDetailBreadcrumb?: boolean;
}

export function SkillsSection(props: SkillsSectionProps) {
  // 工作区和远程连接切换时清空未提交表单，防止上一目标的分类被写入新目标。
  const key = JSON.stringify([
    props.workspaceIdentity?.trim() || props.workspacePath,
    props.remoteSessionId,
    props.localProjectId,
    props.scopeFilter,
  ]);
  return <SkillSettings key={key} {...props} />;
}
function SkillSettings({
  workspacePath,
  workspaceIdentity,
  localProjectId,
  remoteSessionId,
  remoteTarget,
  scopeFilter,
  searchQuery,
  onVisibleCountChange,
  onCreateTask,
  onDetailOpenChange,
  onOpenPluginStore,
  showMarketplaceBreadcrumb = false,
  reportDetailBreadcrumb = false,
}: SkillsSectionProps) {
  const { intl, locale } = useLCodeIntl();
  const platform = usePlatform();
  const baseServices = useBaseWorkspaceServices();
  const plugins = usePluginManagementStore((state) => state.plugins);
  const installedPlugins = usePluginManagementStore((state) => state.installedPlugins);
  const availablePlugins = usePluginManagementStore((state) => state.availablePlugins);
  const pluginListingById = useMemo(
    () => new Map(availablePlugins.map((plugin) => [plugin.id, plugin.listing])),
    [availablePlugins],
  );
  const pluginWorkspacePath = usePluginManagementStore((state) => state.workspacePath);
  const pluginWorkspaceIdentity = usePluginManagementStore((state) => state.workspaceIdentity);
  const pluginConfigScope = usePluginManagementStore((state) => state.configScope);
  const initializePlugins = usePluginManagementStore((state) => state.initialize);
  // useConfirmDialog 是纯 Zustand selector（不含 useState），放在这里不会影响 SkillsSection
  // 既有的「按 useState 调用次序」单测桩（见下方 selectedSkill 附近的注释）。
  const confirmDialog = useConfirmDialog();
  const activeWorkspacePath = workspacePath ?? null;
  const activeWorkspaceIdentity = workspaceIdentity;
  const targetServiceResolution = useWorkspaceServicesResolution(
    activeWorkspacePath,
    remoteSessionId,
    activeWorkspaceIdentity,
    remoteTarget,
  );
  const {
    fileWatcherService,
    lcodeSessionService,
    pluginManagementService,
    skillSyncService,
    skillsService,
  } = targetServiceResolution.services;
  const invalidationOriginId = useId();
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [capability, setCapability] = useState<SkillsCapability | null>(null);
  const [loadedSkillTargetKey, setLoadedSkillTargetKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const query = searchQuery;
  const [selectedSkill, setSelectedSkill] = useState<SkillSummary | null>(null);
  useEffect(() => {
    onDetailOpenChange?.(selectedSkill !== null);
  }, [onDetailOpenChange, selectedSkill]);
  const [diagnostics, setDiagnostics] = useState<SkillDiagnostic[]>([]);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [remoteSkillSyncOpen, setRemoteSkillSyncOpen] = useState(false);
  const [modeChangePending, setModeChangePending] = useState(false);
  const [watchPaths, setWatchPaths] = useState<SkillWatchTarget[]>([]);
  const [categories, setCategories] = useState<SkillCategoryState>();
  const [filter, setFilter] = useState<string | null>(null);
  const [bySource, setBySource] = useState(false);
  const [dialog, setDialog] = useState<"create" | "manage" | null>(null);
  const latestRequestIdRef = useRef(0);
  const activeSkillTargetKey = activeWorkspaceIdentity?.trim() || activeWorkspacePath || "";
  const projectionMatchesTarget =
    !activeWorkspacePath || loadedSkillTargetKey === activeSkillTargetKey;

  useEffect(() => {
    if (!activeWorkspacePath || !targetServiceResolution.rpcReady) return;
    void initializePlugins({
      workspacePath: activeWorkspacePath,
      workspaceIdentity: activeWorkspaceIdentity,
      configScope: scopeFilter,
      pluginService: pluginManagementService,
    });
  }, [
    activeWorkspaceIdentity,
    activeWorkspacePath,
    initializePlugins,
    pluginManagementService,
    scopeFilter,
    targetServiceResolution.rpcReady,
  ]);

  const workspaceLabel = getWorkspaceBasename(activeWorkspacePath);
  const connectedRemoteSyncTarget =
    targetServiceResolution.rpcReady &&
    shouldShowRemoteSyncActions({
      remoteSessionId,
      remoteTarget,
      clientMode: "desktop-continuous" as const,
      hasLocalSourceService: Boolean(baseServices.skillSyncService),
    }) &&
    activeWorkspacePath
      ? remoteTarget
      : null;
  const remoteSkillSyncTargetLabel = connectedRemoteSyncTarget
    ? formatRemoteSkillSyncTarget(connectedRemoteSyncTarget, activeWorkspacePath ?? "")
    : "";

  const renderScopeLabel = useCallback(
    (skill: SkillSummary): string => {
      switch (skill.scope) {
        case "workspace":
          // workspace 作用域显示 workspace 名，没有 workspace 时退回到通用文案。
          return (
            workspaceLabel ||
            intl.formatMessage({
              id: "settings.skills.scope.workspaceFallback",
            })
          );
        case "plugin":
          return skill.pluginName?.trim()
            ? resolvePluginDisplayName(
                {
                  name: skill.pluginName,
                  listing:
                    (skill.pluginId ? pluginListingById.get(skill.pluginId) : undefined) ??
                    resolveUniquePluginListingByName(availablePlugins, skill.pluginName),
                },
                locale,
              )
            : intl.formatMessage({ id: "settings.skills.scope.plugin" });
        case "user":
        default:
          return intl.formatMessage({ id: "settings.skills.scope.personal" });
      }
    },
    [availablePlugins, intl, locale, pluginListingById, workspaceLabel],
  );

  const renderDiagnosticCodeLabel = useCallback(
    (code: SkillDiagnosticCode): string =>
      intl.formatMessage({ id: `settings.skills.diagnostics.code.${code}` }),
    [intl],
  );

  const loadSkills = useCallback(
    async (showBlockingLoading: boolean) => {
      if (!targetServiceResolution.rpcReady) return;
      if (!activeWorkspacePath) {
        setSkills([]);
        setCategories(undefined);
        setCapability(null);
        setDiagnostics([]);
        setWatchPaths([]);
        setError(null);
        setLoading(false);
        setLoadedSkillTargetKey("");
        return;
      }
      const requestTargetKey = activeWorkspaceIdentity?.trim() || activeWorkspacePath;
      setLoading(showBlockingLoading);
      setError(null);
      const requestId = ++latestRequestIdRef.current;
      try {
        const result = await skillsService.list({
          workspacePath: activeWorkspacePath,
          workspaceIdentity: activeWorkspaceIdentity,
          provider: LCODE_AGENT_PROVIDER,
        });
        if (requestId !== latestRequestIdRef.current) {
          return;
        }
        setSkills(result.skills);
        setCategories(result.categories);
        setCapability(result.capability);
        setDiagnostics(result.diagnostics);
        setWatchPaths(result.watchPaths ?? []);
        setLoadedSkillTargetKey(requestTargetKey);
        setLoading(false);
      } catch (loadError) {
        if (requestId !== latestRequestIdRef.current) {
          return;
        }
        setLoadedSkillTargetKey(requestTargetKey);
        setLoading(false);
        setError(loadError instanceof Error ? loadError.message : String(loadError));
      }
    },
    [activeWorkspaceIdentity, activeWorkspacePath, skillsService, targetServiceResolution.rpcReady],
  );

  useEffect(() => {
    if (!targetServiceResolution.rpcReady) {
      latestRequestIdRef.current += 1;
      setLoading(false);
      setError(null);
      setImportDialogOpen(false);
      setRemoteSkillSyncOpen(false);
      setDialog(null);
      setCategories(undefined);
      return;
    }
    // 首屏或切换 Scope target 时必须显示阻塞 loading；手动刷新仍走后台刷新，
    // 避免有当前 target 数据时整块闪烁。
    void loadSkills(true);
  }, [activeWorkspacePath, loadSkills, targetServiceResolution.rpcReady]);

  const enabledPluginSignature = useMemo(() => {
    if (
      (pluginWorkspaceIdentity?.trim() || pluginWorkspacePath || "") !== activeSkillTargetKey ||
      pluginConfigScope !== scopeFilter
    ) {
      return "";
    }
    return plugins
      .filter((plugin) => plugin.enabled)
      .map((plugin) => plugin.id)
      .sort()
      .join("\u0000");
  }, [
    activeSkillTargetKey,
    pluginConfigScope,
    pluginWorkspaceIdentity,
    pluginWorkspacePath,
    plugins,
    scopeFilter,
  ]);
  const lastLoadedPluginSigRef = useRef("");
  useEffect(() => {
    // 插件与技能页签共用 forceMount；在插件页签启停/安装插件后同步重拉技能列表。
    if (!targetServiceResolution.rpcReady || !activeWorkspacePath || !enabledPluginSignature)
      return;
    if (lastLoadedPluginSigRef.current === enabledPluginSignature) return;
    const hadPrevious = lastLoadedPluginSigRef.current !== "";
    lastLoadedPluginSigRef.current = enabledPluginSignature;
    if (hadPrevious) void loadSkills(false);
  }, [activeWorkspacePath, enabledPluginSignature, loadSkills, targetServiceResolution.rpcReady]);

  const refresh = useCallback(async () => {
    await loadSkills(false);
  }, [loadSkills]);

  const refreshSharedSkillStoreForCurrentWorkspace = useCallback(async () => {
    await refreshSharedSkillStoreForWorkspace({
      workspacePath: activeWorkspacePath,
      workspaceIdentity: activeWorkspaceIdentity,
      skillsService,
    });
  }, [activeWorkspaceIdentity, activeWorkspacePath, skillsService]);

  const handleAutoRefresh = useCallback(async () => {
    await Promise.all([refresh(), refreshSharedSkillStoreForCurrentWorkspace()]);
  }, [refresh, refreshSharedSkillStoreForCurrentWorkspace]);

  useSkillsAutoRefresh({
    enabled: targetServiceResolution.rpcReady && Boolean(activeWorkspacePath),
    targetKey: activeSkillTargetKey,
    workspaceIdentity: activeWorkspaceIdentity,
    watchPaths,
    fileWatcherService,
    broadcastService: baseServices.broadcastService,
    originId: invalidationOriginId,
    onRefresh: handleAutoRefresh,
  });

  const setMode = useCallback(
    async (skillId: string, mode: SkillUsageMode) => {
      if (!activeWorkspacePath) {
        return;
      }
      setModeChangePending(true);
      setError(null);
      try {
        await skillsService.setMode({
          workspacePath: activeWorkspacePath,
          workspaceIdentity: activeWorkspaceIdentity,
          skillId,
          mode,
        });
        await invalidateDeferredDraftSessionForSkillChange({
          lcodeSessionService,
          broadcastService: baseServices.broadcastService,
          originId: invalidationOriginId,
          workspacePath: activeWorkspacePath,
          workspaceIdentity: activeWorkspaceIdentity,
          reason: "settings-skill-mode",
        });
        await Promise.all([loadSkills(false), refreshSharedSkillStoreForCurrentWorkspace()]);
      } catch (modeError) {
        setError(modeError instanceof Error ? modeError.message : String(modeError));
      } finally {
        setModeChangePending(false);
      }
    },
    [
      activeWorkspaceIdentity,
      activeWorkspacePath,
      baseServices.broadcastService,
      invalidationOriginId,
      loadSkills,
      refreshSharedSkillStoreForCurrentWorkspace,
      skillsService,
      lcodeSessionService,
    ],
  );

  // 删除本地技能：plugin 作用域技能不可单独删除（由卸载插件管理），调用方已在 UI 层屏蔽其入口。
  // 复用应用根部已挂载的确认弹窗 store（useConfirmDialog），与子智能体删除流程保持一致。
  const handleDeleteSkill = useCallback(
    async (skill: SkillSummary) => {
      if (!activeWorkspacePath || skill.scope === "plugin") {
        return;
      }
      const confirmed = await confirmDialog({
        title: intl.formatMessage({ id: "settings.skills.delete.title" }),
        description: intl.formatMessage(
          { id: "settings.skills.delete.description" },
          { name: skill.name },
        ),
        confirmLabel: intl.formatMessage({ id: "common.delete" }),
      });
      if (!confirmed) {
        return;
      }
      try {
        await skillsService.deleteSkill({
          workspacePath: activeWorkspacePath,
          workspaceIdentity: activeWorkspaceIdentity,
          skillId: skill.id,
        });
        await invalidateDeferredDraftSessionForSkillChange({
          lcodeSessionService,
          broadcastService: baseServices.broadcastService,
          originId: invalidationOriginId,
          workspacePath: activeWorkspacePath,
          workspaceIdentity: activeWorkspaceIdentity,
          reason: "settings-skill-delete",
        });
        if (selectedSkill?.id === skill.id) {
          setSelectedSkill(null);
        }
        await Promise.all([loadSkills(false), refreshSharedSkillStoreForCurrentWorkspace()]);
      } catch (deleteError) {
        setError(deleteError instanceof Error ? deleteError.message : String(deleteError));
      }
    },
    [
      activeWorkspaceIdentity,
      activeWorkspacePath,
      baseServices.broadcastService,
      confirmDialog,
      intl,
      invalidationOriginId,
      loadSkills,
      refreshSharedSkillStoreForCurrentWorkspace,
      selectedSkill,
      skillsService,
      lcodeSessionService,
    ],
  );

  const scopedProviderSkills = useMemo(() => {
    const allProviderSkills = filterSkillsForProvider(skills, LCODE_AGENT_PROVIDER);
    const pluginStoreMatchesTarget =
      (pluginWorkspaceIdentity?.trim() || pluginWorkspacePath || "") ===
        (activeWorkspaceIdentity?.trim() || activeWorkspacePath || "") &&
      pluginConfigScope === scopeFilter;
    return selectSkillsForScope(
      allProviderSkills,
      pluginStoreMatchesTarget ? selectPluginsForScope(plugins, installedPlugins, scopeFilter) : [],
      scopeFilter,
    );
  }, [
    activeWorkspaceIdentity,
    activeWorkspacePath,
    installedPlugins,
    pluginWorkspaceIdentity,
    pluginWorkspacePath,
    pluginConfigScope,
    plugins,
    scopeFilter,
    skills,
  ]);
  const library = useMemo(
    () =>
      projectSkillLibrary(scopedProviderSkills, categories?.custom ?? [], locale, query, filter),
    [scopedProviderSkills, categories, locale, query, filter],
  );
  const filteredSkillCount = library.count;
  const saveCategory = useSkillCategoryActions({
    workspacePath: activeWorkspacePath,
    workspaceIdentity: activeWorkspaceIdentity,
    service: skillsService,
    categories:
      targetServiceResolution.rpcReady && projectionMatchesTarget ? categories : undefined,
    refresh,
    refreshCreatedSkill: handleAutoRefresh,
    lcodeSessionService,
    broadcastService: baseServices.broadcastService,
    originId: invalidationOriginId,
    resetFilter: (removedId) =>
      setFilter((current) => (removedId && current !== removedId ? current : null)),
  });
  const categoryProps = { custom: library.custom, builtin: library.builtin, onSave: saveCategory };
  const pluginIconItemById = useMemo(
    () =>
      new Map(
        plugins.map((plugin) => [
          plugin.id,
          { name: plugin.name, listing: pluginListingById.get(plugin.id) },
        ]),
      ),
    [pluginListingById, plugins],
  );
  useEffect(() => {
    if (!activeWorkspacePath) {
      onVisibleCountChange?.(0);
      return;
    }
    if (!targetServiceResolution.rpcReady || loading || !projectionMatchesTarget) return;
    onVisibleCountChange?.(filteredSkillCount);
  }, [
    activeWorkspacePath,
    filteredSkillCount,
    loading,
    onVisibleCountChange,
    projectionMatchesTarget,
    targetServiceResolution.rpcReady,
  ]);
  const creatorTarget = skillCreatorTarget(
    { workspacePath, workspaceIdentity, localProjectId, remoteSessionId },
    targetServiceResolution,
  );
  const handleCreateSkill = () => {
    if (!creatorTarget || !onCreateTask) return;
    const effectiveProvider: LCodeProvider = LCODE_AGENT_PROVIDER;
    const providerSkills = filterSkillsForProvider(skills, effectiveProvider);
    // 优先匹配官方启用态技能创建器，避免被未启用项或第三方同名技能截获。
    const skillCreator =
      providerSkills.find(
        (skill) =>
          skill.name === "skill-creator" &&
          skill.scope === "plugin" &&
          skill.enabled &&
          skill.pluginId === LCODE_SKILL_CREATOR_ID,
      ) ?? providerSkills.find((skill) => skill.name === "skill-creator" && skill.enabled);
    const markdown = buildSkillMentionMarkdown("skill-creator", skillCreator?.path);

    // v4 迁移删除旧 pendingComposerPrefill 后，这个入口仍手工操作 session
    // store，只剩返回聊天页的导航，skill-creator 文本没有进入新 Composer。统一委托
    // Root 的新任务入口，让草稿持久化、workspaceIdentity 隔离和 Composer 插入保持单一路径。
    onCreateTask({
      ...creatorTarget,
      provider: effectiveProvider,
      initialPrompt: `${markdown} `,
      initialPromptMention: {
        id: `skill:${skillCreator?.id ?? "skill-creator"}`,
        category: "skills",
        label: "skill-creator",
        value: "skill-creator",
        markdown,
        ...(skillCreator?.description ? { description: skillCreator.description } : {}),
        ...(skillCreator
          ? {
              data: {
                path: skillCreator.path,
                scope: skillCreator.scope,
              },
            }
          : {}),
      },
    });
  };

  const detailSkill = selectedSkill
    ? (skills.find((skill) => skill.id === selectedSkill.id) ?? selectedSkill)
    : null;
  const selectedSkillPublishedAt = formatSkillPublishedAt(detailSkill?.metadata?.publishedAt);
  const openSkillFilePath = useCallback(
    async (path: string) => {
      const result = await platform.openInFileManager(path);
      if (!result.success) {
        toast(intl.formatMessage({ id: "appHeader.openInFileManagerFailed" }));
      }
    },
    [intl, platform],
  );

  // 诊断条数不等于加载失败的技能数；同一次扫描可以返回可用技能和多个目录级警告。
  // 按严重级别展示真实统计，避免把 warning 误报成“所有技能加载失败”。
  const diagnosticErrorCount = diagnostics.filter(
    (diagnostic) => diagnostic.severity === "error",
  ).length;
  const diagnosticWarningCount = diagnostics.length - diagnosticErrorCount;
  const diagnosticsSummary =
    diagnostics.length > 0
      ? intl.formatMessage(
          { id: "settings.skills.diagnostics.summary" },
          {
            errorCount: String(diagnosticErrorCount),
            warningCount: String(diagnosticWarningCount),
          },
        )
      : "";
  const renderSkillRow = (skill: SkillSummary) => {
    const pluginIconItem = skill.pluginId
      ? pluginIconItemById.get(skill.pluginId)
      : skill.pluginName
        ? {
            name: skill.pluginName,
            listing: resolveUniquePluginListingByName(availablePlugins, skill.pluginName),
          }
        : undefined;
    return (
      <div
        key={skill.id}
        className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2 px-3 py-3 transition-colors hover:bg-hover @lg:grid-cols-[auto_minmax(0,1fr)_auto] @lg:gap-3 @lg:px-4"
      >
        {skill.scope === "plugin" && pluginIconItem ? (
          <PluginStoreAvatar
            item={pluginIconItem}
            className="size-9 rounded-lg border border-border/60 bg-surface"
          />
        ) : (
          <div
            className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-surface text-foreground-subtle"
            aria-hidden="true"
          >
            <WandSparkles className="size-4" />
          </div>
        )}
        <div
          role="button"
          tabIndex={0}
          className="min-w-0 cursor-default rounded-md outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused focus-visible:ring-offset-2 focus-visible:ring-offset-card"
          onClick={() => setSelectedSkill(skill)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              setSelectedSkill(skill);
            }
          }}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="truncate text-ui-base font-medium text-foreground">{skill.name}</span>
            {!bySource && (
              <span className="max-w-40 truncate text-ui-xs text-foreground-subtle">
                {renderScopeLabel(skill)}
              </span>
            )}
            <ExtensionSecurityBadge report={skill.securityReport} />
            <SkillRoiBadge skill={skill} />
          </div>
          <div className="mt-0.5 truncate text-ui-sm text-foreground-subtle">
            {resolveSkillDisplayDescription(skill, locale) ||
              intl.formatMessage({
                id: "settings.skills.noDescription",
              })}
          </div>
        </div>
        <div className="col-span-2 flex min-w-0 flex-wrap items-center justify-end gap-2 @lg:col-span-1">
          <SkillCategoryMenu {...categoryProps} skill={skill} showLabel={bySource} />
          <SkillUsageModeSelect
            name={skill.name}
            mode={resolveSkillUsageMode({ mode: skill.mode, enable: skill.enabled })}
            disabled={modeChangePending}
            onChange={(mode) => void setMode(skill.id, mode)}
          />
          {skill.scope === "plugin" ? null : (
            <TooltipButton
              type="button"
              variant="ghost"
              size="icon-sm"
              className="shrink-0 text-foreground-subtle hover:bg-destructive/10 hover:text-destructive"
              aria-label={intl.formatMessage({ id: "common.delete" })}
              hint={intl.formatMessage({ id: "common.delete" })}
              onClick={() => void handleDeleteSkill(skill)}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </TooltipButton>
          )}
        </div>
      </div>
    );
  };

  const openCreate = () => (saveCategory ? setDialog("create") : handleCreateSkill());
  const skillHeaderActions = (
    <SettingsResourceHeaderActions
      onRefresh={() => void Promise.all([refresh(), refreshSharedSkillStoreForCurrentWorkspace()])}
      onImport={() => setImportDialogOpen(true)}
      onNew={openCreate}
      newDisabled={!saveCategory && !(creatorTarget && onCreateTask)}
      newTestId="skill-categories-new-skill"
      importDisabled={!capability?.userScopeAvailable}
      importActionId="settings.skills.import.open"
      newActionId="settings.skills.create.open"
    />
  );
  const remoteSyncAction = connectedRemoteSyncTarget ? (
    <ControlHintTooltip title={intl.formatMessage({ id: "settings.skills.remoteSync.open" })}>
      <Button
        type="button"
        variant="outline"
        size="icon-lg"
        aria-label={intl.formatMessage({
          id: "settings.skills.remoteSync.open",
        })}
        onClick={() => setRemoteSkillSyncOpen(true)}
      >
        <UploadCloud className="size-3.5" aria-hidden="true" />
      </Button>
    </ControlHintTooltip>
  ) : null;

  return (
    <div className="space-y-4">
      {/* 独立 Skills 分区的详情是弹窗，不属于页面级导航；只有插件容器需要上报详情层级。 */}
      {reportDetailBreadcrumb && detailSkill ? (
        <SettingsBreadcrumbReporter
          items={
            showMarketplaceBreadcrumb
              ? [
                  {
                    label: intl.formatMessage({ id: "settings.plugins.title" }),
                    onSelect: () => setSelectedSkill(null),
                  },
                  { label: detailSkill.name },
                ]
              : [{ label: detailSkill.name }]
          }
          onSectionSelect={
            showMarketplaceBreadcrumb && onOpenPluginStore
              ? onOpenPluginStore
              : () => setSelectedSkill(null)
          }
        />
      ) : null}
      {remoteSyncAction ? <div className="flex justify-end">{remoteSyncAction}</div> : null}

      {connectedRemoteSyncTarget ? (
        <div className="rounded-lg border border-border bg-card px-3 py-2 text-ui-base text-foreground-subtle">
          {intl.formatMessage(
            { id: "settings.skills.remoteContext" },
            { target: remoteSkillSyncTargetLabel },
          )}
        </div>
      ) : null}

      {targetServiceResolution.rpcReady && diagnostics.length > 0 ? (
        <SkillsDiagnosticsBanner
          diagnostics={diagnostics}
          open={diagnosticsOpen}
          summary={diagnosticsSummary}
          expandLabel={intl.formatMessage({ id: "settings.skills.diagnostics.expand" })}
          collapseLabel={intl.formatMessage({ id: "settings.skills.diagnostics.collapse" })}
          onToggle={() => setDiagnosticsOpen((prev) => !prev)}
          renderCodeLabel={renderDiagnosticCodeLabel}
        />
      ) : null}
      {targetServiceResolution.rpcReady && !capability?.userScopeAvailable ? (
        <div className="rounded-lg border border-border bg-card px-3 py-2 text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.skills.userScopeDesktopOnly" })}
        </div>
      ) : null}
      {targetServiceResolution.rpcReady && error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive">
          {error}
        </div>
      ) : null}
      <p className="text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "settings.skills.mode.help" })}
      </p>
      {targetServiceResolution.rpcReady && !loading && projectionMatchesTarget && (
        <SkillRoiSummaryBanner
          skills={skills}
          disabled={modeChangePending}
          onSetMode={setMode}
          skillsService={targetServiceResolution.services.skillsService}
        />
      )}
      {!targetServiceResolution.rpcReady ? (
        <PluginLoadingState label={intl.formatMessage({ id: "common.connecting" })} />
      ) : loading || !projectionMatchesTarget ? (
        <PluginLoadingState label={intl.formatMessage({ id: "common.loading" })} />
      ) : (
        <div className="@container min-w-0">
          <SkillLibrary
            library={library}
            bySource={bySource}
            setBySource={setBySource}
            onFilter={setFilter}
            onManage={saveCategory ? () => setDialog("manage") : undefined}
            actions={skillHeaderActions}
            renderRow={renderSkillRow}
            sourceLabel={renderScopeLabel}
          />
        </div>
      )}
      {saveCategory && dialog === "create" && (
        <SkillCreateDialog
          {...categoryProps}
          onSave={saveCategory}
          initialCategoryId={library.selectedId}
          scope={scopeFilter}
          canCreate={scopeFilter === "workspace" || Boolean(capability?.userScopeAvailable)}
          onCreateWithAI={creatorTarget && onCreateTask ? handleCreateSkill : undefined}
          onClose={() => setDialog(null)}
        />
      )}
      {saveCategory && dialog === "manage" && (
        <SkillCategoryManager
          {...categoryProps}
          onSave={saveCategory}
          onClose={() => setDialog(null)}
        />
      )}
      <Dialog
        open={selectedSkill !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedSkill(null);
          }
        }}
      >
        <DialogContent className="max-h-[min(80vh,640px)] max-w-xl overflow-hidden p-0">
          {detailSkill ? (
            <div className="flex min-h-0 flex-col">
              <DialogHeader className="border-b border-popover-border px-4 pt-4 pb-3">
                <DialogTitle className="truncate pr-8 text-ui-lg">{detailSkill.name}</DialogTitle>
              </DialogHeader>
              <div className="min-h-0 space-y-4 overflow-auto px-4 py-5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-ui-base font-medium">
                    {intl.formatMessage({ id: "settings.skillForms.category" })}
                  </span>
                  <SkillCategoryMenu {...categoryProps} skill={detailSkill} showLabel detail />
                </div>
                {detailSkill.securityReport ? (
                  <ExtensionSecurityReportPanel
                    report={detailSkill.securityReport}
                    showRecommendManual={
                      detailSkill.securityReport.recommendedSkillMode === "manual" &&
                      resolveSkillUsageMode({
                        mode: detailSkill.mode,
                        enable: detailSkill.enabled,
                      }) === "auto"
                    }
                    recommendManualPending={modeChangePending}
                    onSwitchToManual={() => void setMode(detailSkill.id, "manual")}
                  />
                ) : null}
                <div className="grid gap-1.5">
                  <div className="text-ui-base font-medium text-foreground">
                    {intl.formatMessage({
                      id: "settings.skills.detail.description",
                    })}
                  </div>
                  <div className="max-h-40 overflow-auto whitespace-pre-wrap text-ui-base/relaxed text-foreground-subtle">
                    {resolveSkillDisplayDescription(detailSkill, locale) ||
                      intl.formatMessage({
                        id: "settings.skills.noDescription",
                      })}
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
                  <SkillDetailField
                    label={intl.formatMessage({
                      id: "settings.skills.detail.scope",
                    })}
                    value={renderScopeLabel(detailSkill)}
                  />
                  <SkillDetailField
                    label={intl.formatMessage({
                      id: "settings.skills.detail.status",
                    })}
                    value={intl.formatMessage({
                      id: `settings.skills.mode.${resolveSkillUsageMode({ mode: detailSkill.mode, enable: detailSkill.enabled })}`,
                    })}
                  />
                  <SkillDetailField
                    label={intl.formatMessage({
                      id: "settings.skills.detail.version",
                    })}
                    value={detailSkill.metadata?.version}
                    mono
                  />
                  <SkillDetailField
                    label={intl.formatMessage({
                      id: "settings.skills.detail.slug",
                    })}
                    value={detailSkill.metadata?.slug}
                    mono
                  />
                  <SkillDetailField
                    label={intl.formatMessage({
                      id: "settings.skills.detail.publishedAt",
                    })}
                    value={selectedSkillPublishedAt}
                    mono
                  />
                  <SkillDetailField
                    label={intl.formatMessage({
                      id: "settings.skills.detail.ownerId",
                    })}
                    value={detailSkill.metadata?.ownerId}
                    mono
                    className="col-span-2"
                  />
                  <SkillPathDetailField
                    label={intl.formatMessage({
                      id: "settings.skills.detail.path",
                    })}
                    path={detailSkill.path}
                    openLabel={intl.formatMessage({
                      id: "settings.skills.detail.openPath",
                    })}
                    onOpen={
                      targetServiceResolution.isRemoteTarget
                        ? undefined
                        : () => void openSkillFilePath(detailSkill.path)
                    }
                  />
                </div>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
      <SkillsImportDialog
        open={importDialogOpen && targetServiceResolution.rpcReady}
        workspacePath={activeWorkspacePath}
        workspaceIdentity={activeWorkspaceIdentity}
        settingsSyncService={targetServiceResolution.services.settingsSyncService}
        onOpenChange={setImportDialogOpen}
        onImported={async () => {
          await invalidateDeferredDraftSessionForSkillChange({
            lcodeSessionService,
            broadcastService: baseServices.broadcastService,
            originId: invalidationOriginId,
            workspacePath: activeWorkspacePath,
            workspaceIdentity: activeWorkspaceIdentity,
            reason: "settings-skill-import",
          });
          await Promise.all([refresh(), refreshSharedSkillStoreForCurrentWorkspace()]);
        }}
      />
      <RemoteSyncDialogs
        canSyncSkills={Boolean(
          targetServiceResolution.rpcReady && connectedRemoteSyncTarget && activeWorkspacePath,
        )}
        canSyncMcp={false}
        skillOpen={remoteSkillSyncOpen && targetServiceResolution.rpcReady}
        mcpOpen={false}
        onSkillOpenChange={setRemoteSkillSyncOpen}
        onMcpOpenChange={() => {}}
        localSkillSyncService={baseServices.skillSyncService}
        remoteSkillSyncService={skillSyncService}
        remoteTarget={connectedRemoteSyncTarget}
        skillWorkspacePath={activeWorkspacePath ?? ""}
        mcpWorkspacePath=""
        workspaceIdentity={activeWorkspaceIdentity}
        onSkillsSynced={async () => {
          await invalidateDeferredDraftSessionForSkillChange({
            lcodeSessionService,
            broadcastService: baseServices.broadcastService,
            originId: invalidationOriginId,
            workspacePath: activeWorkspacePath,
            workspaceIdentity: activeWorkspaceIdentity,
            reason: "settings-remote-skill-sync",
          });
          await Promise.all([refresh(), refreshSharedSkillStoreForCurrentWorkspace()]);
        }}
        onMcpSynced={() => {}}
      />
    </div>
  );
}
