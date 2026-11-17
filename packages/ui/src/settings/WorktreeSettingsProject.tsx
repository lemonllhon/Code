import { WorktreeNameEditor, EnvironmentPolicySettings } from "./WorktreeSettingsEditors.js";
import { useEffect, useState } from "react";
import type { WorktreeSettingsTarget } from "@/store/worktreeSidebarStore.js";
import { WorktreeTaskActions } from "@/worktree/WorktreeTaskActions.js";
import { ArrowLeft, Plus, RefreshCw } from "lucide-react";
import type { WorktreeBinding } from "@lcode/services";
import type { CreateTaskRequest } from "@/app-shell/types.js";
import type { WorkspaceTabState } from "@/store/tabStore.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { useWorktreeManagement } from "@/hooks/useWorktreeManagement.js";
import { useWorktreeDeletionProjection } from "@/hooks/useWorktreeDeletionProjection.js";
import { useTabStore } from "@/store/TabStoreProvider.js";
import { useWorkspaceTaskNavigation } from "@/app-shell/useWorkspaceTaskNavigation.js";
import { useWorkbenchGroupStore } from "@/v4/workbenchGroupStore.js";
import { usePaneLayoutStore } from "@/v4/paneLayoutStore.js";
import { Button } from "@/components/ui/button.js";
import { WorktreeSettingsList } from "./WorktreeSettingsList.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { WorktreeManagementActions } from "@/worktree/WorktreeManagementActions.js";
import { RuntimeEnvironmentDetails } from "@/worktree/RuntimeEnvironmentDetails.js";
import { WorktreeGeneralSettings } from "./WorktreeGeneralSettings.js";
import { WorktreeSettingsCreation } from "./WorktreeSettingsCreation.js";
import { Switch } from "@/components/ui/switch.js";
import type { SidebarExecutionSetsResult } from "@/hooks/useSidebarExecutionSets.js";
import { WorktreeExecutionSetManagement } from "./WorktreeExecutionSetManagement.js";
import { executionSetRepositoryPlans } from "@lcode/shared";
import { filterManagementExecutionSets } from "@/lib/worktreeManagementProjects.js";

export function WorktreeSettingsProject({
  section,
  hostScope,
  view,
  onViewChange,
  bindings,
  executionSets,
  selected,
  navigationTarget,
  project,
  canSelectDirectory,
  loading,
  refresh,
  onSelect,
  onSelectExecutionSet,
  onSectionChange,
  onCreateTask,
}: {
  section: "worktrees" | "environments";
  hostScope: boolean;
  view: "general" | "worktrees";
  onViewChange(view: "general" | "worktrees"): void;
  bindings: WorktreeBinding[];
  executionSets: SidebarExecutionSetsResult;
  selected?: WorktreeBinding;
  navigationTarget?: WorktreeSettingsTarget;
  project?: WorkspaceTabState;
  canSelectDirectory: boolean;
  loading: boolean;
  refresh(): Promise<void>;
  onSelect(binding?: WorktreeBinding): void;
  onSelectExecutionSet(entry: SidebarExecutionSetsResult["entries"][number]): void;
  onSectionChange(section: "worktrees" | "environments"): void;
  onCreateTask(request: CreateTaskRequest): void;
}) {
  const { intl } = useLCodeIntl();
  const text = (key: string) => intl.formatMessage({ id: `settings.worktrees.${key}` });
  const flex = (key: string) => intl.formatMessage({ id: `worktree.flex.${key}` });
  const [createOpen, setCreateOpen] = useState(false);
  useEffect(() => {
    if (navigationTarget?.action === "create") setCreateOpen(true);
  }, [navigationTarget]);
  const management = useWorktreeManagement(
    project?.workspacePath ?? "",
    project?.workspaceIdentity,
    hostScope,
  );
  const activateTabByPath = useTabStore((state) => state.activateTabByPath);
  const { handleSelectTask } = useWorkspaceTaskNavigation({
    intl,
    workspaceAbsPath: project?.workspacePath ?? "",
    workspaceIdentity: project?.workspaceIdentity,
    activateTabByPath,
    onNavigateToTask: () => {
      // 设置页可从另一项目打开审核；退出旧分屏选择，避免审核请求被不可见会话消费。
      useWorkbenchGroupStore.getState().deactivateActiveGroup();
      usePaneLayoutStore.getState().resetToPrimaryPane();
    },
  });
  const deleted = useWorktreeDeletionProjection();
  const [search, setSearch] = useState("");
  const openEnvironment = () => onSectionChange("environments");
  const selectedOwner = selected?.ownerRef;
  const selectedSet = executionSets.entries.find(
    (entry) =>
      entry.snapshot.id === navigationTarget?.executionSetId &&
      (entry.origin.workspaceIdentity?.trim() || entry.origin.workspacePath) ===
        (navigationTarget.workspaceIdentity?.trim() || navigationTarget.workspacePath),
  );
  const activeView = selected || selectedSet || section === "environments" ? "worktrees" : view;
  const scopedSets = filterManagementExecutionSets(executionSets.entries, project, hostScope);
  const executionSet =
    selected && selectedOwner?.kind === "executionSet"
      ? executionSets.entries.find(
          (entry) =>
            entry.snapshot.id === selectedOwner.executionSetId &&
            executionSetRepositoryPlans(entry.snapshot).some(
              (repository) =>
                repository.bindingId === selected.id &&
                repository.commonDirectory === selected.commonDirectory,
            ),
        )
      : undefined;
  return (
    <Tabs
      value={activeView}
      onValueChange={(value) => onViewChange(value as "general" | "worktrees")}
      className="min-w-0 gap-4"
    >
      {section === "worktrees" ? (
        <TabsList aria-label={text("title")} className="sticky top-0 z-10 shrink-0">
          <TabsTrigger value="general">{text("general")}</TabsTrigger>
          <TabsTrigger value="worktrees">{text("list")}</TabsTrigger>
        </TabsList>
      ) : null}
      {!selected && !selectedSet && section === "worktrees" ? (
        <TabsContent
          value="general"
          forceMount
          hidden={activeView !== "general"}
          className="min-w-0 space-y-3"
        >
          <div className="flex min-w-0 items-start gap-2">
            <p className="min-w-0 flex-1 text-ui-sm text-foreground-subtle">{flex("scopeHint")}</p>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={management.loading || management.pending}
              aria-label={intl.formatMessage({ id: "worktree.refresh" })}
              onClick={() => void Promise.all([refresh(), management.refresh()])}
            >
              <RefreshCw className="size-4" />
            </Button>
          </div>
          {management.settings ? (
            <WorktreeGeneralSettings
              key={JSON.stringify(management.settings)}
              settings={management.settings}
              pending={management.pending}
              save={management.save}
              canSelectDirectory={canSelectDirectory}
            />
          ) : null}
        </TabsContent>
      ) : null}
      {!selected && section === "environments" && project ? (
        <EnvironmentPolicySettings project={project} />
      ) : null}
      {management.error ? (
        <p role="alert" className="break-words text-ui-sm text-destructive">
          {management.error}
        </p>
      ) : null}
      {management.cleanupResult ? (
        <div role="status" className="space-y-1 text-ui-sm">
          <p>
            {intl.formatMessage(
              { id: "settings.worktrees.cleanupResult" },
              {
                archived: management.cleanupResult.archivedIds.length,
                skipped: management.cleanupResult.skipped.length,
              },
            )}
          </p>
          {management.cleanupResult.skipped.map((item) => (
            <p className="break-words text-foreground-subtle" key={item.bindingId}>
              {bindings.find((binding) => binding.id === item.bindingId)?.displayName ??
                bindings.find((binding) => binding.id === item.bindingId)?.branch ??
                item.bindingId}
              : {item.reason}
            </p>
          ))}
        </div>
      ) : null}
      <TabsContent
        value="worktrees"
        forceMount
        hidden={activeView !== "worktrees"}
        className="min-w-0 space-y-3"
        aria-label={text("list")}
      >
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
          {selected || section === "environments" ? (
            <h3
              className="min-w-0 flex-1 truncate text-ui-lg font-medium"
              title={selected?.displayName ?? selected?.branch}
            >
              {selected
                ? (selected.displayName ?? selected.branch)
                : text(section === "worktrees" ? "list" : "linkedEnvironments")}
            </h3>
          ) : null}
          {section === "worktrees" ? (
            <>
              <Button variant="outline" disabled={!project} onClick={() => setCreateOpen(true)}>
                <Plus className="size-3.5" />
                {flex("create")}
              </Button>
              {!selected ? (
                <Button
                  variant="ghost"
                  disabled={management.pending}
                  onClick={() => void management.previewCleanup()}
                >
                  {text("cleanup")}
                </Button>
              ) : null}
            </>
          ) : null}
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={loading || management.loading || management.pending}
            aria-label={intl.formatMessage({ id: "worktree.refresh" })}
            onClick={() => void Promise.all([refresh(), management.refresh()])}
          >
            <RefreshCw className="size-4" />
          </Button>
        </div>
        {management.cleanupPlan && !selected ? (
          <section
            className="space-y-2 rounded-xl border border-border p-3 text-ui-sm"
            data-testid="worktree-cleanup-preview"
          >
            <p className="font-medium">{flex("cleanupPreview")}</p>
            <p>{flex(hostScope ? "scope.host" : "scope.project")}</p>
            <ul>
              {management.cleanupPlan.candidates.map((item) => (
                <li key={item.id} className="break-all">
                  {item.displayName} · {item.workspacePath}
                </li>
              ))}
            </ul>
            {!management.cleanupPlan.candidates.length ? <p>{flex("noCandidates")}</p> : null}
            <p>{flex("cleanupHint")}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={management.pending || !management.cleanupPlan.candidates.length}
                onClick={() => void management.cleanup().then(() => refresh())}
              >
                {flex("confirmCleanup")}
              </Button>
              <Button
                variant="ghost"
                disabled={management.pending}
                onClick={management.clearCleanupPlan}
              >
                {flex("cancel")}
              </Button>
            </div>
          </section>
        ) : null}
        {selectedSet && section === "worktrees" ? (
          <div className="min-w-0 space-y-3" data-testid="worktree-settings-set-details">
            <Button variant="ghost" onClick={() => onSelect()}>
              <ArrowLeft className="size-3.5" />
              {text("backToList")}
            </Button>
            <WorktreeExecutionSetManagement
              key={selectedSet.snapshot.id}
              entry={selectedSet}
              sets={executionSets}
              onCreateTask={onCreateTask}
            />
          </div>
        ) : selected && project ? (
          <div className="min-w-0 space-y-3" data-testid="worktree-settings-details">
            <Button variant="ghost" onClick={() => onSelect()}>
              <ArrowLeft className="size-3.5" />
              {text("backToList")}
            </Button>
            {section === "worktrees" ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  {selected.ownerRef?.kind !== "executionSet" ? (
                    <Button
                      disabled={selected.status !== "ready"}
                      onClick={() =>
                        onCreateTask({
                          targetWorkspace: project,
                          createSource: "project",
                          worktree: {
                            bindingId: selected.id,
                            bindingOwnerTaskId: selected.taskId,
                            label: selected.displayName ?? selected.branch,
                          },
                        })
                      }
                    >
                      {flex("newChat")}
                    </Button>
                  ) : null}
                  <label className="flex items-center gap-2 text-ui-sm">
                    <Switch
                      aria-label={flex("protect")}
                      disabled={management.pending || selected.external}
                      checked={Boolean(selected.protected)}
                      onCheckedChange={(value) => void management.protect(selected.id, value)}
                    />
                    {flex("protect")}
                  </label>
                </div>
                {executionSet ? (
                  <WorktreeExecutionSetManagement
                    key={executionSet.snapshot.id}
                    entry={executionSet}
                    sets={executionSets}
                    onCreateTask={onCreateTask}
                  />
                ) : selectedOwner?.kind === "executionSet" ? (
                  <p role="status" className="text-ui-sm text-foreground-subtle">
                    {text("executionSetUnavailable")}
                  </p>
                ) : null}
                {selected.ownerRef?.kind === "executionSet" ? (
                  <WorktreeTaskActions
                    workspacePath={selected.originalWorkspacePath}
                    workspaceIdentity={selected.originalWorkspaceIdentity}
                    workspaceRemoteSessionId={project.remoteSessionId}
                    bindingId={selected.id}
                    busy={false}
                  />
                ) : null}
                <WorktreeManagementActions
                  key={`${selected.id}:${navigationTarget?.requestId ?? ""}`}
                  defaultDeleteOpen={navigationTarget?.action === "delete"}
                  workspacePath={project.workspacePath}
                  workspaceIdentity={project.workspaceIdentity}
                  workspaceRemoteSessionId={project.remoteSessionId}
                  sessionId={selected.taskId}
                  bindingId={selected.id}
                  busy={false}
                  renderContent={(content) => content}
                  showEnvironment={false}
                  nameEditor={
                    <WorktreeNameEditor
                      key={selected.id}
                      binding={selected}
                      pending={management.pending}
                      onSave={management.rename}
                    />
                  }
                  environmentAction={
                    <Button size="sm" variant="ghost" onClick={openEnvironment}>
                      {intl.formatMessage({ id: "settings.environments.title" })}
                    </Button>
                  }
                  onSelectSession={(sessionId) =>
                    handleSelectTask(project.workspacePath, sessionId, project.workspaceIdentity)
                  }
                  onWorktreeDeleted={(binding) => {
                    deleted(binding);
                    onSelect();
                    void refresh();
                  }}
                />
              </>
            ) : (
              <RuntimeEnvironmentDetails
                binding={selected}
                workspacePath={project.workspacePath}
                workspaceIdentity={project.workspaceIdentity}
                workspaceRemoteSessionId={project.remoteSessionId}
                onSettled={() => void refresh()}
              />
            )}
          </div>
        ) : (
          <WorktreeSettingsList
            bindings={bindings}
            search={search}
            onSearch={setSearch}
            loading={loading}
            section={section}
            onSelect={(binding) => onSelect(binding)}
            executionSets={section === "worktrees" ? scopedSets : []}
            onSelectExecutionSet={onSelectExecutionSet}
          />
        )}
      </TabsContent>
      {project ? (
        <WorktreeSettingsCreation
          project={project}
          open={createOpen}
          onOpenChange={setCreateOpen}
          refresh={refresh}
        />
      ) : null}
    </Tabs>
  );
}
