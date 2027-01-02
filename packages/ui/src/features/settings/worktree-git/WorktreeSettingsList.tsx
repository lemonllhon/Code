import type { WorktreeBinding } from "@lcode/services";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { SettingsSearchInput } from "@/features/settings/shell/SettingsSearchInput.js";
import {
  SettingsEmptyState,
  SettingsStatusBadge,
  type SettingsTone,
} from "@/features/settings/shell/SettingsPrimitives.js";
import type { SidebarExecutionSetEntry } from "@/features/sidebar/hooks/useSidebarExecutionSets.js";
import { executionSetRepositoryPlans, executionSetResourcePlans } from "@lcode/shared";
import { useSidebarText } from "@/features/sidebar/tree/sidebarText.js";
import { Badge } from "@/components/ui/badge.js";
import { executionSetManagementSessions } from "@/features/worktree/model/executionSetManagement.js";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
} from "@/components/ui/context-menu.js";

export function WorktreeSettingsList({
  bindings,
  search,
  onSearch,
  loading,
  section,
  onSelect,
  executionSets = [],
  onSelectExecutionSet,
  onDeleteBinding,
  onDeleteExecutionSet,
  canDeleteExecutionSet,
  canDeleteBinding,
  ownerSet,
  showExecutionSets = true,
}: {
  bindings: WorktreeBinding[];
  search: string;
  onSearch(value: string): void;
  loading: boolean;
  section: "worktrees" | "environments";
  onSelect(binding: WorktreeBinding): void;
  executionSets?: SidebarExecutionSetEntry[];
  onSelectExecutionSet?(entry: SidebarExecutionSetEntry): void;
  onDeleteBinding?(binding: WorktreeBinding): void;
  onDeleteExecutionSet?(entry: SidebarExecutionSetEntry): void;
  canDeleteExecutionSet?(entry: SidebarExecutionSetEntry): boolean;
  canDeleteBinding?(binding: WorktreeBinding): boolean;
  ownerSet?(binding: WorktreeBinding): SidebarExecutionSetEntry | undefined;
  showExecutionSets?: boolean;
}) {
  const { intl } = useLCodeIntl();
  const sidebarText = useSidebarText();
  const text = (key: string) => intl.formatMessage({ id: `settings.worktrees.${key}` });
  const filtered = bindings.filter((binding) =>
    `${binding.displayName ?? ""} ${binding.branch} ${binding.checkoutPath} ${binding.originalWorkspacePath}`
      .toLocaleLowerCase()
      .includes(search.trim().toLocaleLowerCase()),
  );
  const filteredSets = (showExecutionSets ? executionSets : []).filter(({ snapshot, origin }) =>
    `${snapshot.name} ${origin.workspacePath}`
      .toLocaleLowerCase()
      .includes(search.trim().toLocaleLowerCase()),
  );
  const bindingTone = (binding: WorktreeBinding): SettingsTone => {
    if (section === "environments") return binding.environmentRef ? "brand" : "neutral";
    if (binding.status === "ready") return "success";
    if (binding.status === "failed") return "destructive";
    return "neutral";
  };
  return (
    <>
      <SettingsSearchInput
        type="text"
        aria-label={showExecutionSets ? sidebarText("worksets") : text("search")}
        placeholder={showExecutionSets ? sidebarText("worksets") : text("search")}
        value={search}
        onClear={() => onSearch("")}
        onChange={(event) => onSearch(event.target.value)}
      />
      {loading ? (
        <p role="status" className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "worktree.loading" })}
        </p>
      ) : null}
      {filteredSets.length ? (
        <ul
          className="overflow-hidden divide-y divide-border/70 rounded-xl border border-card-border bg-card"
          data-testid="worktree-settings-execution-sets"
        >
          {filteredSets.map((entry) => {
            const setTone: SettingsTone = entry.snapshot.deletion
              ? entry.snapshot.error
                ? "destructive"
                : "warning"
              : entry.snapshot.status === "ready"
                ? "success"
                : entry.snapshot.status === "failed"
                  ? "destructive"
                  : "neutral";
            return (
              <li
                key={`${entry.origin.workspaceIdentity?.trim() || entry.origin.workspacePath}:${entry.snapshot.id}`}
              >
                <ContextMenu>
                  <ContextMenuTrigger asChild>
                    <button
                      type="button"
                      className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-hover/50"
                      onClick={() => onSelectExecutionSet?.(entry)}
                    >
                      <span className="min-w-0 flex-1 space-y-0.5">
                        <span className="flex min-w-0 items-center gap-2 text-ui-base font-medium text-foreground">
                          <Badge variant="secondary" className="shrink-0">
                            {sidebarText("worksetLabel")}
                          </Badge>
                          <span className="truncate" title={entry.snapshot.name}>
                            {entry.snapshot.name}
                          </span>
                        </span>
                        <span
                          className="block truncate text-ui-sm text-foreground-subtle"
                          title={entry.origin.workspacePath}
                        >
                          {sidebarText("executionSet")} ·{" "}
                          {
                            (entry.snapshot.deletion
                              ? executionSetResourcePlans(entry.snapshot)
                              : executionSetRepositoryPlans(entry.snapshot)
                            ).length
                          }{" "}
                          {sidebarText("repositories")} ·{" "}
                          {intl.formatMessage(
                            { id: "worktree.set.chatCount" },
                            { count: executionSetManagementSessions(entry.snapshot).length },
                          )}{" "}
                          · <span className="font-mono">{entry.origin.workspacePath}</span>
                        </span>
                      </span>
                      <SettingsStatusBadge tone={setTone} showDot>
                        {entry.snapshot.deletion
                          ? sidebarText(
                              entry.snapshot.error ? "deletionIncomplete" : "executionSetDeleting",
                            )
                          : sidebarText(`executionSetStatus_${entry.snapshot.status}`)}
                      </SettingsStatusBadge>
                    </button>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuItem onSelect={() => onSelectExecutionSet?.(entry)}>
                      {sidebarText("manage")}
                    </ContextMenuItem>
                    {canDeleteExecutionSet?.(entry) ? (
                      <ContextMenuItem
                        variant="destructive"
                        onSelect={() => onDeleteExecutionSet?.(entry)}
                      >
                        {sidebarText("deleteExecutionSet")}
                      </ContextMenuItem>
                    ) : null}
                  </ContextMenuContent>
                </ContextMenu>
              </li>
            );
          })}
        </ul>
      ) : null}
      <ul
        className={
          filtered.length
            ? "overflow-hidden divide-y divide-border/70 rounded-xl border border-card-border bg-card"
            : "hidden"
        }
        data-testid="worktree-settings-list"
      >
        {filtered.map((binding) => (
          <li
            key={`${binding.originalWorkspaceIdentity?.trim() || binding.originalWorkspacePath}:${binding.id}`}
          >
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <button
                  type="button"
                  className="flex w-full min-w-0 flex-wrap items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-hover/50"
                  onClick={() => onSelect(binding)}
                >
                  <span className="min-w-0 flex-1 basis-40 space-y-0.5">
                    <span
                      className="flex min-w-0 items-center gap-2 text-ui-base font-medium text-foreground"
                      title={binding.branch}
                    >
                      <Badge variant="outline" className="shrink-0">
                        {sidebarText(
                          binding.external
                            ? "externalWorktree"
                            : binding.ownerRef?.kind === "executionSet"
                              ? "worktreeMember"
                              : "independentWorktree",
                        )}
                      </Badge>
                      <span className="truncate">{binding.displayName ?? binding.branch}</span>
                    </span>
                    <span
                      className="block truncate font-mono text-ui-sm text-foreground-subtle"
                      title={binding.checkoutPath}
                    >
                      {binding.checkoutPath}
                    </span>
                    <span
                      className="block truncate font-mono text-ui-xs text-foreground-subtlest"
                      title={binding.originalWorkspacePath}
                    >
                      {binding.originalWorkspacePath}
                    </span>
                    {binding.ownerRef?.kind === "executionSet" ? (
                      <span className="flex min-w-0 flex-wrap gap-x-2 text-ui-xs text-foreground-subtle">
                        <span className="min-w-0 truncate">
                          {ownerSet?.(binding)?.snapshot.name ?? binding.ownerRef.executionSetId}
                        </span>
                        {ownerSet?.(binding) ? (
                          <span>
                            {intl.formatMessage(
                              { id: "worktree.set.chatCount" },
                              {
                                count: executionSetManagementSessions(ownerSet(binding)!.snapshot)
                                  .length,
                              },
                            )}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                  </span>
                  <SettingsStatusBadge tone={bindingTone(binding)} showDot>
                    {section === "environments"
                      ? intl.formatMessage({
                          id: `runtimeEnvironment.policy.${binding.environmentRef ? "managed" : "local"}`,
                        })
                      : intl.formatMessage({ id: `worktree.binding.${binding.status}` })}
                  </SettingsStatusBadge>
                </button>
              </ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuItem onSelect={() => onSelect(binding)}>
                  {sidebarText("manage")}
                </ContextMenuItem>
                {ownerSet?.(binding) ? (
                  <ContextMenuItem onSelect={() => onSelectExecutionSet?.(ownerSet(binding)!)}>
                    {sidebarText("manageWorkset")}
                  </ContextMenuItem>
                ) : null}
                {canDeleteBinding?.(binding) && onDeleteBinding ? (
                  <ContextMenuItem variant="destructive" onSelect={() => onDeleteBinding(binding)}>
                    {binding.ownerRef?.kind === "executionSet"
                      ? sidebarText("deleteExecutionSet")
                      : intl.formatMessage({
                          id: binding.external ? "worktree.detach" : "worktree.discard",
                        })}
                  </ContextMenuItem>
                ) : null}
              </ContextMenuContent>
            </ContextMenu>
          </li>
        ))}
      </ul>
      {!loading && !filtered.length && !filteredSets.length ? (
        <SettingsEmptyState
          description={
            search.trim() ? text("noMatches") : intl.formatMessage({ id: "worktree.noWorktrees" })
          }
        />
      ) : null}
    </>
  );
}
