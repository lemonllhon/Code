import type { GitRepositorySummary, SessionExecutionMode } from "@lcode/shared";
import { GitBranchIcon, InfoIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { resolveGitBranchTriggerLabel } from "@/features/git/branch-switcher/display.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function GitCommitExecutionSummary({
  workspacePath,
  executionMode,
  summary,
  added,
  removed,
}: {
  workspacePath: string;
  executionMode: SessionExecutionMode;
  summary: GitRepositorySummary;
  added: number;
  removed: number;
}) {
  const { intl, locale } = useLCodeIntl();
  const text = (field: string) =>
    intl.formatMessage({ id: `git.commitWorkflow.${executionMode}.${field}` });
  const number = new Intl.NumberFormat(locale);
  const branchLabel = resolveGitBranchTriggerLabel({
    headRefType: summary.headRefType,
    currentBranchName: summary.branchName,
    detachedLabel: intl.formatMessage({ id: "git.head.detached" }),
    fallbackLabel: intl.formatMessage({ id: "git.branchSwitcher.label" }),
  });
  return (
    <div
      className="flex h-10 min-w-0 shrink-0 items-center gap-2 px-3 text-ui-sm"
      data-testid="git-commit-execution-summary"
    >
      {/* 审核使用实际执行目录。共享目录的分支切换不能由某个会话的审核入口发起。 */}
      <span className="flex min-w-0 items-center gap-1 font-mono text-ui-sm">
        <GitBranchIcon className="size-4 shrink-0" />
        <span className="max-w-40 truncate" title={branchLabel}>
          {branchLabel}
        </span>
      </span>
      <span className="min-w-0 flex-1 truncate text-foreground-subtle">{text("branchLabel")}</span>
      <div className="flex shrink-0 gap-1.5 font-mono text-ui-sm">
        <span className="text-diff-added">+{number.format(added)}</span>
        <span className="text-diff-removed">−{number.format(removed)}</span>
      </div>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            data-testid="git-review-context"
            aria-label={intl.formatMessage({ id: "git.review.executionDetails" })}
          >
            <InfoIcon className="size-3.5 text-foreground-subtle" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="max-w-80 gap-2 rounded-md text-ui-sm"
          data-testid="git-review-context-content"
        >
          <p>{text("hint")}</p>
          <p className="text-foreground-subtle">
            {intl.formatMessage({ id: "git.commitWorkflow.directory" })}
          </p>
          <p className="break-all font-mono">{workspacePath}</p>
        </PopoverContent>
      </Popover>
    </div>
  );
}
