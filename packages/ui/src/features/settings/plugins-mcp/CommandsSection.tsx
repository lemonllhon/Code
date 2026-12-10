/* eslint-disable max-lines -- 命令管理面板集中维护列表、表单和外部导入入口，拆分会增加跨状态跳转成本 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CommandConfig, RemoteTarget, UserCommand, LCodeCommand } from "@lcode/shared";
import { isUserCommand, LCODE_COMMAND_AGENT_SOURCE } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { toast } from "@/components/ui/toast.js";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import { useCommands } from "@/features/settings/plugins-mcp/hooks/useCommands.js";
import { useWorkspaceServicesResolution } from "@/shared/hooks/useWorkspaceServices.js";
import { isEditableUserCommand } from "./CommandCard.js";
import { getPluginWorkspaceKey } from "./PluginScopeMenu.js";
import { CommandsImportDialog } from "@/features/settings/prompts-memory/ExternalAgentImportDialog.js";
import { groupCommandsByPlugin } from "./pluginManagedResourceGroups.js";
import { PluginLoadingState, PluginSearchEmptyState } from "./PluginInstallEmptyState.js";
import { usePluginManagementStore } from "@/features/settings/plugins-mcp/store/pluginManagementStore.js";
import { selectCommandsForScope, selectPluginsForScope } from "./pluginCapabilityProjection.js";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import {
  resolveCommandScopeRecovery,
  resolveCommandStorageTarget,
  shouldRefreshCurrentCommandList,
} from "./commandWorkspaceScope.js";
import {
  buildCanonicalPluginListingMap,
  groupPluginCommandsCanonically,
  syncSlashCommandsAfterCommandMutation,
} from "./commandPluginGrouping.js";
import { CommandEditorView, CommandsGroupedContent } from "./CommandsSectionViews.js";

interface CommandsSectionProps {
  workspacePath?: string | null;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  remoteTarget?: RemoteTarget;
  scopeFilter: "user" | "workspace";
  parentScopeKey: string;
  workspaceTabs: WorkspaceTabState[];
  searchQuery: string;
  onVisibleCountChange?: (count: number) => void;
  onEditorOpenChange?: (open: boolean) => void;
  onFormScopeKeyChange?: (scopeKey: string | null) => void;
}

export function CommandsSection({
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  remoteTarget,
  scopeFilter,
  parentScopeKey,
  workspaceTabs,
  searchQuery,
  onVisibleCountChange,
  onEditorOpenChange,
  onFormScopeKeyChange,
}: CommandsSectionProps) {
  const { intl } = useLCodeIntl();
  const confirmDialog = useConfirmDialog();

  const currentWorkspaceKey = workspaceIdentity?.trim() || workspacePath || "";
  const currentWorkspaceTab = workspaceTabs.find(
    (tab) => getPluginWorkspaceKey(tab) === currentWorkspaceKey,
  );
  // 列表按 Scope target 收到 workspacePath，但命令与插件服务仍取自当前
  // ServiceProvider，会把 B 的路径发往 A 的 remote host。两者统一走 target 解析结果，
  // 并在连接就绪前暂停 RPC，不回退到当前激活 workspace 的 service。
  const listServiceResolution = useWorkspaceServicesResolution(
    currentWorkspaceTab?.workspacePath ?? workspacePath,
    currentWorkspaceTab?.remoteSessionId ?? remoteSessionId,
    currentWorkspaceTab?.workspaceIdentity ?? workspaceIdentity,
    currentWorkspaceTab?.remoteTarget ?? remoteTarget,
  );
  const { commandsService, lcodeSessionService, pluginManagementService, settingsSyncService } =
    listServiceResolution.services;

  const {
    commands,
    capability,
    loading,
    error,
    operatingCommandId,
    projectionMatchesTarget,
    refresh,
    deleteCommand,
    toggleCommand,
  } = useCommands({
    workspacePath: workspacePath ?? undefined,
    workspaceIdentity,
    commandsService,
    enabled: listServiceResolution.rpcReady,
  });

  const [showForm, setShowForm] = useState(false);
  const [editingCommand, setEditingCommand] = useState<UserCommand | null>(null);
  const [saving, setSaving] = useState(false);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [formScopeKey, setFormScopeKey] = useState(parentScopeKey);
  const formTargetWorkspace = workspaceTabs.find(
    (tab) => getPluginWorkspaceKey(tab) === formScopeKey,
  );
  const formServiceTarget = formTargetWorkspace ?? currentWorkspaceTab;
  const formServiceResolution = useWorkspaceServicesResolution(
    formServiceTarget?.workspacePath ?? workspacePath,
    formServiceTarget?.remoteSessionId ?? remoteSessionId,
    formServiceTarget?.workspaceIdentity ?? workspaceIdentity,
    formServiceTarget?.remoteTarget ?? remoteTarget,
  );
  const formServices = formServiceResolution.services;

  useEffect(() => {
    const recovery = resolveCommandScopeRecovery({
      editing: Boolean(editingCommand),
      scopeKey: formScopeKey,
      workspaceTabs,
    });
    if (recovery === "keep") return;
    // 目标 Workspace 关闭后不能继续向失效路径写入；新建回退 User，编辑直接退出。
    if (recovery === "close-editor") {
      setEditingCommand(null);
      setShowForm(false);
      return;
    }
    setFormScopeKey("user");
  }, [editingCommand, formScopeKey, workspaceTabs]);

  const plugins = usePluginManagementStore((state) => state.plugins);
  const pluginStoreWorkspacePath = usePluginManagementStore((state) => state.workspacePath);
  const pluginStoreWorkspaceIdentity = usePluginManagementStore((state) => state.workspaceIdentity);
  const pluginConfigScope = usePluginManagementStore((state) => state.configScope);
  const installedPlugins = usePluginManagementStore((state) => state.installedPlugins);
  const availablePlugins = usePluginManagementStore((state) => state.availablePlugins);
  const initializePlugins = usePluginManagementStore((state) => state.initialize);

  useEffect(() => {
    if (!workspacePath || !listServiceResolution.rpcReady) return;
    void initializePlugins({
      workspacePath,
      workspaceIdentity,
      configScope: scopeFilter,
      pluginService: pluginManagementService,
    });
  }, [
    initializePlugins,
    listServiceResolution.rpcReady,
    pluginManagementService,
    scopeFilter,
    workspaceIdentity,
    workspacePath,
  ]);

  const handleSave = useCallback(
    async (config: CommandConfig, scopeKey: string) => {
      if (!formServiceResolution.rpcReady) {
        toast(intl.formatMessage({ id: "common.connecting" }));
        return;
      }
      setSaving(true);
      try {
        const { storageLevel, workspace: targetWorkspace } = resolveCommandStorageTarget(
          scopeKey,
          workspaceTabs,
        );
        const targetWorkspacePath =
          storageLevel === "project" ? targetWorkspace?.workspacePath : undefined;
        if (storageLevel === "project" && !targetWorkspacePath) {
          throw new Error("Selected Workspace is no longer available");
        }
        if (editingCommand) {
          await formServices.commandsService.updateCommandFile({
            agentSource: editingCommand.agentSource,
            commandId: editingCommand.id,
            config,
            oldFilePath: editingCommand.filePath,
            storageLevel,
            workspacePath: targetWorkspacePath,
          });
        } else {
          await formServices.commandsService.writeCommandFile({
            config,
            agentSource: LCODE_COMMAND_AGENT_SOURCE,
            storageLevel,
            workspacePath: targetWorkspacePath,
          });
        }
        if (shouldRefreshCurrentCommandList(scopeKey, currentWorkspaceKey)) {
          await refresh();
        }
        // 修复依据：命令新增/编辑后立即同步 Composer `/` 菜单并失效未激活草稿会话。
        await syncSlashCommandsAfterCommandMutation({
          commandsService: formServices.commandsService,
          lcodeSessionService: formServices.lcodeSessionService,
          reason: editingCommand ? "command-updated" : "command-created",
          workspacePath: targetWorkspace?.workspacePath ?? workspacePath,
          workspaceIdentity: targetWorkspace?.workspaceIdentity ?? workspaceIdentity,
        });
        setShowForm(false);
        setEditingCommand(null);
        setFormScopeKey("user");
      } catch (saveError) {
        const message = saveError instanceof Error ? saveError.message : String(saveError);
        if (message.includes("exists") || message.includes("already")) {
          toast(
            intl.formatMessage(
              { id: "forms.validation.fileExists" },
              { fileName: `${config.name.replace(/^\//, "")}.md` },
            ),
          );
        } else {
          toast(message);
        }
      } finally {
        setSaving(false);
      }
    },
    [
      currentWorkspaceKey,
      editingCommand,
      formServiceResolution.rpcReady,
      formServices.commandsService,
      formServices.lcodeSessionService,
      intl,
      refresh,
      workspaceIdentity,
      workspacePath,
      workspaceTabs,
    ],
  );

  const handleDelete = useCallback(
    async (command: LCodeCommand) => {
      if (!isEditableUserCommand(command)) return;
      const confirmed = await confirmDialog({
        title: intl.formatMessage({ id: "settings.commands.delete.title" }),
        description: intl.formatMessage(
          { id: "settings.commands.delete.description" },
          { name: command.name },
        ),
        confirmLabel: intl.formatMessage({ id: "common.delete" }),
      });
      if (!confirmed) return;
      try {
        await deleteCommand({
          agentSource: command.agentSource,
          commandId: command.id,
          filePath: command.filePath,
        });
        await syncSlashCommandsAfterCommandMutation({
          commandsService,
          lcodeSessionService,
          reason: "command-deleted",
          workspacePath,
          workspaceIdentity,
        });
        setEditingCommand(null);
        setShowForm(false);
      } catch (deleteError) {
        toast(deleteError instanceof Error ? deleteError.message : String(deleteError));
      }
    },
    [
      commandsService,
      confirmDialog,
      deleteCommand,
      intl,
      lcodeSessionService,
      workspaceIdentity,
      workspacePath,
    ],
  );

  const handleToggle = useCallback(
    async (command: LCodeCommand, enabled: boolean) => {
      if (!isUserCommand(command)) return;
      try {
        await toggleCommand({
          agentSource: command.agentSource,
          commandId: command.id,
          filePath: command.filePath,
          enabled,
        });
        await syncSlashCommandsAfterCommandMutation({
          commandsService,
          lcodeSessionService,
          reason: "command-toggled",
          workspacePath,
          workspaceIdentity,
        });
      } catch (toggleError) {
        toast(toggleError instanceof Error ? toggleError.message : String(toggleError));
      }
    },
    [commandsService, lcodeSessionService, toggleCommand, workspaceIdentity, workspacePath],
  );

  const handleEdit = useCallback(
    (command: LCodeCommand) => {
      if (!isEditableUserCommand(command)) {
        return;
      }
      setFormScopeKey(command.scope === "project" ? parentScopeKey : "user");
      setEditingCommand(command);
      setShowForm(false);
    },
    [parentScopeKey],
  );

  const handleAddNew = useCallback(() => {
    setFormScopeKey(parentScopeKey);
    setEditingCommand(null);
    setShowForm(true);
  }, [parentScopeKey]);

  const handleCancelForm = useCallback(() => {
    setFormScopeKey("user");
    setShowForm(false);
    setEditingCommand(null);
  }, []);

  const handleFormScopeKeyChange = useCallback(
    (scopeKey: string) => {
      setFormScopeKey(scopeKey);
      onFormScopeKeyChange?.(scopeKey);
    },
    [onFormScopeKeyChange],
  );

  // pluginManagementStore 是全局单例，Plugins tab 的 PluginList 与本页在
  // effectiveCommandScopeKey ≠ selectedScopeKey 时会用不同 target 交替初始化它。
  // PluginList 已用 storeKey!==targetKey 自保护，这里复用同一模式，避免插件贡献的
  // 命令分组短暂取自别的 target 的插件投影。
  const pluginStoreMatchesTarget =
    (pluginStoreWorkspaceIdentity?.trim() || pluginStoreWorkspacePath || "") ===
      currentWorkspaceKey && pluginConfigScope === scopeFilter;
  const scopedPlugins = useMemo(
    () =>
      pluginStoreMatchesTarget ? selectPluginsForScope(plugins, installedPlugins, scopeFilter) : [],
    [installedPlugins, plugins, pluginStoreMatchesTarget, scopeFilter],
  );
  const enabledPluginSignature = useMemo(
    () =>
      pluginStoreMatchesTarget
        ? scopedPlugins
            .filter((plugin) => plugin.enabled)
            .map((plugin) => plugin.id)
            .sort()
            .join(",")
        : null,
    [pluginStoreMatchesTarget, scopedPlugins],
  );
  const lastSyncedPluginSigRef = useRef<string | null>(null);
  useEffect(() => {
    if (!listServiceResolution.rpcReady || enabledPluginSignature === null) return;
    if (lastSyncedPluginSigRef.current === null) {
      lastSyncedPluginSigRef.current = enabledPluginSignature;
      return;
    }
    if (lastSyncedPluginSigRef.current !== enabledPluginSignature) {
      lastSyncedPluginSigRef.current = enabledPluginSignature;
      void refresh();
    }
  }, [enabledPluginSignature, listServiceResolution.rpcReady, refresh]);

  const scopedCommands = useMemo(
    () => selectCommandsForScope(commands, scopedPlugins, scopeFilter),
    [commands, scopeFilter, scopedPlugins],
  );
  const groupedCommands = useMemo(
    () => groupCommandsByPlugin(scopedCommands, searchQuery),
    [scopedCommands, searchQuery],
  );
  const filteredCommandCount = groupedCommands.local.length + groupedCommands.plugin.length;
  useEffect(() => {
    if (!listServiceResolution.rpcReady || loading || !projectionMatchesTarget) return;
    onVisibleCountChange?.(filteredCommandCount);
  }, [
    filteredCommandCount,
    listServiceResolution.rpcReady,
    loading,
    onVisibleCountChange,
    projectionMatchesTarget,
  ]);
  const pluginListingById = useMemo(
    () => buildCanonicalPluginListingMap(availablePlugins),
    [availablePlugins],
  );
  const pluginCommandGroups = useMemo(
    () => groupPluginCommandsCanonically(groupedCommands.plugin),
    [groupedCommands.plugin],
  );
  const hasEmptySearchResult = Boolean(searchQuery.trim()) && filteredCommandCount === 0;
  const directInstalledCommandCount = scopedCommands.filter(isUserCommand).length;
  const hideInstalledGroup = Boolean(searchQuery.trim()) && groupedCommands.local.length === 0;

  const isFormView = showForm || editingCommand !== null;
  useEffect(() => {
    onEditorOpenChange?.(isFormView);
    onFormScopeKeyChange?.(isFormView ? formScopeKey : null);
    return () => {
      onEditorOpenChange?.(false);
      onFormScopeKeyChange?.(null);
    };
  }, [formScopeKey, isFormView, onEditorOpenChange, onFormScopeKeyChange]);
  if (isFormView) {
    return (
      <CommandEditorView
        editingCommand={editingCommand}
        formScopeKey={formScopeKey}
        workspaceTabs={workspaceTabs}
        saving={saving}
        saveDisabled={!formServiceResolution.rpcReady}
        onScopeKeyChange={handleFormScopeKeyChange}
        onSave={handleSave}
        onCancel={handleCancelForm}
        onDelete={handleDelete}
      />
    );
  }

  return (
    <div className="space-y-6">
      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive">
          {error}
        </div>
      ) : null}

      {!listServiceResolution.rpcReady ? (
        <PluginLoadingState label={intl.formatMessage({ id: "common.connecting" })} />
      ) : loading || !projectionMatchesTarget ? (
        <PluginLoadingState label={intl.formatMessage({ id: "common.loading" })} />
      ) : hasEmptySearchResult ? (
        <PluginSearchEmptyState
          label={intl.formatMessage({ id: "settings.plugin.commands.searchEmpty" })}
        />
      ) : (
        <CommandsGroupedContent
          localCommands={groupedCommands.local}
          pluginCommandGroups={pluginCommandGroups}
          pluginListingById={pluginListingById}
          directInstalledCommandCount={directInstalledCommandCount}
          hideInstalledGroup={hideInstalledGroup}
          searchQuery={searchQuery}
          operatingCommandId={operatingCommandId}
          importDisabled={!capability?.userScopeAvailable}
          onRefresh={() => void refresh()}
          onImport={() => setImportDialogOpen(true)}
          onAddNew={handleAddNew}
          onEdit={handleEdit}
          onToggle={handleToggle}
        />
      )}
      <CommandsImportDialog
        open={importDialogOpen && listServiceResolution.rpcReady}
        workspacePath={workspacePath}
        workspaceIdentity={workspaceIdentity}
        settingsSyncService={settingsSyncService}
        onOpenChange={setImportDialogOpen}
        onImported={async () => {
          await refresh();
          await syncSlashCommandsAfterCommandMutation({
            commandsService,
            lcodeSessionService,
            reason: "commands-imported",
            workspacePath,
            workspaceIdentity,
          });
        }}
      />
    </div>
  );
}
