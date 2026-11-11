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
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue,
} from "@/components/ui/select.js";
import { WorktreeManagementActions } from "@/worktree/WorktreeManagementActions.js";
import { RuntimeEnvironmentDetails } from "@/worktree/RuntimeEnvironmentDetails.js";
import { WorktreeGeneralSettings } from "./WorktreeGeneralSettings.js";
import { WorktreeCreationPanel } from "@/worktree/WorktreeCreationPanel.js";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
} from "@/components/ui/dialog.js";
import { Switch } from "@/components/ui/switch.js";

export function WorktreeSettingsProject({
  section,
  bindings,
  selected,
  navigationTarget,
  project,
  canSelectDirectory,
  loading,
  refresh,
  onSelect,
  onSectionChange,
  onCreateTask,
}: {
  section: "worktrees" | "environments";
  bindings: WorktreeBinding[];
  selected?: WorktreeBinding;
  navigationTarget?: WorktreeSettingsTarget;
  project?: WorkspaceTabState;
  canSelectDirectory: boolean;
  loading: boolean;
  refresh(): Promise<void>;
  onSelect(binding?: WorktreeBinding): void;
  onSectionChange(section: "worktrees" | "environments"): void;
  onCreateTask(request: CreateTaskRequest): void;
}) {
  const { intl } = useLCodeIntl();
  const text = (key: string) => intl.formatMessage({ id: `settings.worktrees.${key}` });
  const flex = (key: string) => intl.formatMessage({ id: `worktree.flex.${key}` });
  const [hostScope, setHostScope] = useState(false);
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
  const filtered = bindings.filter((binding) =>
    `${binding.displayName ?? ""} ${binding.branch} ${binding.checkoutPath}`
      .toLocaleLowerCase()
      .includes(search.toLocaleLowerCase()),
  );
  const openEnvironment = () => onSectionChange("environments");
  return (
    <div className="min-w-0 space-y-6">
      {!selected && section === "worktrees" ? (
        <div className="space-y-2">
          <Select
            value={hostScope ? "host" : "project"}
            disabled={management.pending}
            onValueChange={(value) => setHostScope(value === "host")}
          >
            <SelectTrigger aria-label={flex("scope")} data-testid="worktree-management-scope">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="project">{flex("scope.project")}</SelectItem>
              <SelectItem value="host">{flex("scope.host")}</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-ui-sm text-foreground-subtle">{flex("scopeHint")}</p>
        </div>
      ) : null}
      {!selected && section === "worktrees" && management.settings ? (
        <WorktreeGeneralSettings
          key={JSON.stringify(management.settings)}
          settings={management.settings}
          pending={management.pending}
          save={management.save}
          canSelectDirectory={canSelectDirectory}
        />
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
      <section className="min-w-0 space-y-3" aria-label={text("list")}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3
            className="min-w-0 flex-1 truncate text-ui-lg font-medium"
            title={selected?.displayName ?? selected?.branch}
          >
            {selected
              ? (selected.displayName ?? selected.branch)
              : text(section === "worktrees" ? "list" : "linkedEnvironments")}
          </h3>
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
            disabled={loading}
            aria-label={intl.formatMessage({ id: "worktree.refresh" })}
            onClick={() => void refresh()}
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
        {selected && project ? (
          <div className="min-w-0 space-y-3" data-testid="worktree-settings-details">
            <Button variant="ghost" onClick={() => onSelect()}>
              <ArrowLeft className="size-3.5" />
              {text("backToList")}
            </Button>
            {section === "worktrees" ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    disabled={
                      selected.status !== "ready" || selected.ownerRef?.kind === "executionSet"
                    }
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
          <>
            <Input
              aria-label={text("search")}
              placeholder={text("search")}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            {loading ? (
              <p role="status" className="text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "worktree.loading" })}
              </p>
            ) : null}
            <ul className="divide-y divide-border" data-testid="worktree-settings-list">
              {filtered.map((binding) => (
                <li key={binding.id}>
                  <button
                    type="button"
                    className="flex w-full min-w-0 flex-wrap items-center gap-2 rounded-md px-2 py-3 text-left hover:bg-surface-hover"
                    onClick={() => onSelect(binding)}
                  >
                    <span className="min-w-0 flex-1 basis-40">
                      <span className="block truncate text-ui-base" title={binding.branch}>
                        {binding.displayName ?? binding.branch}
                      </span>
                      <span
                        className="block truncate text-ui-sm text-foreground-subtle"
                        title={binding.checkoutPath}
                      >
                        {binding.checkoutPath}
                      </span>
                    </span>
                    <span className="text-ui-sm text-foreground-subtle">
                      {section === "environments"
                        ? intl.formatMessage({
                            id: `runtimeEnvironment.policy.${binding.environmentRef ? "managed" : "local"}`,
                          })
                        : intl.formatMessage({ id: `worktree.binding.${binding.status}` })}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {!loading && !filtered.length ? (
              <p className="text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "worktree.noWorktrees" })}
              </p>
            ) : null}
          </>
        )}
      </section>
      {project ? (
        <Dialog
          open={createOpen}
          onOpenChange={(open) => {
            setCreateOpen(open);
            if (!open) void refresh();
          }}
        >
          <DialogContent
            className="max-h-[85dvh] overflow-y-auto sm:max-w-xl"
            onInteractOutside={(event) => event.preventDefault()}
          >
            <DialogHeader>
              <DialogTitle>{flex("create")}</DialogTitle>
              <DialogDescription className="break-all">{project.workspacePath}</DialogDescription>
            </DialogHeader>
            {createOpen ? (
              <WorktreeCreationPanel
                workspacePath={project.workspacePath}
                workspaceIdentity={project.workspaceIdentity}
                onDone={() => {
                  setCreateOpen(false);
                  void refresh();
                }}
              />
            ) : null}
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
