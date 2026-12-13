import {
  executionSetResourcePlans,
  type ExecutionSetSnapshot,
  type ExecutionSetRepositoryView,
} from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

/** 删除进度包含退休资源；只读元数据不要求原仓库仍是 Git 仓库。 */
export function WorktreeExecutionSetRepositories({
  snapshot,
  views,
}: {
  snapshot: ExecutionSetSnapshot;
  views: ExecutionSetRepositoryView[];
}) {
  const { intl } = useLCodeIntl();
  const plans = executionSetResourcePlans(snapshot);
  return (
    <ul
      className="space-y-2 rounded-lg border border-border/70 bg-surface/40 p-2.5 text-ui-sm"
      data-testid="worktree-settings-set-repositories"
    >
      {views.map((view) => (
        <li key={view.repositoryId} className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
            <span className="min-w-0 flex-1 break-all font-mono">
              {view.binding?.originalWorkspacePath ??
                plans.find((plan) => plan.id === view.repositoryId)?.repositoryRoot}
            </span>
            {view.binding ? (
              <span className="shrink-0 text-foreground-subtle">
                {intl.formatMessage({ id: `worktree.binding.${view.binding.status}` })}
              </span>
            ) : null}
          </div>
          {view.error || view.binding?.error ? (
            <p className="break-words text-destructive">{view.error || view.binding?.error}</p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
