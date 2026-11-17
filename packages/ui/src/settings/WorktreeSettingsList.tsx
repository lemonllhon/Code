import type { WorktreeBinding } from "@lcode/services";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { Input } from "@/components/ui/input.js";
import type { SidebarExecutionSetEntry } from "@/hooks/useSidebarExecutionSets.js";
import { executionSetRepositoryPlans } from "@lcode/shared";
import { useSidebarText } from "@/WorkspaceSidebar/sidebarText.js";

export function WorktreeSettingsList({
  bindings,
  search,
  onSearch,
  loading,
  section,
  onSelect,
  executionSets = [],
  onSelectExecutionSet,
}: {
  bindings: WorktreeBinding[];
  search: string;
  onSearch(value: string): void;
  loading: boolean;
  section: "worktrees" | "environments";
  onSelect(binding: WorktreeBinding): void;
  executionSets?: SidebarExecutionSetEntry[];
  onSelectExecutionSet?(entry: SidebarExecutionSetEntry): void;
}) {
  const { intl } = useLCodeIntl();
  const sidebarText = useSidebarText();
  const text = (key: string) => intl.formatMessage({ id: `settings.worktrees.${key}` });
  const filtered = bindings.filter((binding) =>
    `${binding.displayName ?? ""} ${binding.branch} ${binding.checkoutPath} ${binding.originalWorkspacePath}`
      .toLocaleLowerCase()
      .includes(search.trim().toLocaleLowerCase()),
  );
  const filteredSets = executionSets.filter(({ snapshot, origin }) =>
    `${snapshot.name} ${origin.workspacePath}`
      .toLocaleLowerCase()
      .includes(search.trim().toLocaleLowerCase()),
  );
  return (
    <>
      <Input
        aria-label={text("search")}
        placeholder={text("search")}
        value={search}
        onChange={(event) => onSearch(event.target.value)}
      />
      {loading ? (
        <p role="status" className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "worktree.loading" })}
        </p>
      ) : null}
      {filteredSets.length ? (
        <ul className="divide-y divide-border" data-testid="worktree-settings-execution-sets">
          {filteredSets.map((entry) => (
            <li
              key={`${entry.origin.workspaceIdentity?.trim() || entry.origin.workspacePath}:${entry.snapshot.id}`}
            >
              <button
                type="button"
                className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-3 text-left hover:bg-surface-hover"
                onClick={() => onSelectExecutionSet?.(entry)}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui-base" title={entry.snapshot.name}>
                    {entry.snapshot.name}
                  </span>
                  <span
                    className="block truncate text-ui-sm text-foreground-subtle"
                    title={entry.origin.workspacePath}
                  >
                    {sidebarText("executionSet")} ·{" "}
                    {executionSetRepositoryPlans(entry.snapshot).length}{" "}
                    {sidebarText("repositories")} · {entry.origin.workspacePath}
                  </span>
                </span>
                <span className="shrink-0 text-ui-sm text-foreground-subtle">
                  {sidebarText(`executionSetStatus_${entry.snapshot.status}`)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <ul className="divide-y divide-border" data-testid="worktree-settings-list">
        {filtered.map((binding) => (
          <li
            key={`${binding.originalWorkspaceIdentity?.trim() || binding.originalWorkspacePath}:${binding.id}`}
          >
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
                <span
                  className="block truncate text-ui-xs text-foreground-subtlest"
                  title={binding.originalWorkspacePath}
                >
                  {binding.originalWorkspacePath}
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
      {!loading && !filtered.length && !filteredSets.length ? (
        <p className="text-ui-sm text-foreground-subtle">
          {search.trim() ? text("noMatches") : intl.formatMessage({ id: "worktree.noWorktrees" })}
        </p>
      ) : null}
    </>
  );
}
