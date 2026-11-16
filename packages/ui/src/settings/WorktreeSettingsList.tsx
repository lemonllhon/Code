import type { WorktreeBinding } from "@lcode/services";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { Input } from "@/components/ui/input.js";

export function WorktreeSettingsList({
  bindings,
  search,
  onSearch,
  loading,
  section,
  onSelect,
}: {
  bindings: WorktreeBinding[];
  search: string;
  onSearch(value: string): void;
  loading: boolean;
  section: "worktrees" | "environments";
  onSelect(binding: WorktreeBinding): void;
}) {
  const { intl } = useLCodeIntl();
  const text = (key: string) => intl.formatMessage({ id: `settings.worktrees.${key}` });
  const filtered = bindings.filter((binding) =>
    `${binding.displayName ?? ""} ${binding.branch} ${binding.checkoutPath} ${binding.originalWorkspacePath}`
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
      {!loading && !filtered.length ? (
        <p className="text-ui-sm text-foreground-subtle">
          {search.trim() ? text("noMatches") : intl.formatMessage({ id: "worktree.noWorktrees" })}
        </p>
      ) : null}
    </>
  );
}
