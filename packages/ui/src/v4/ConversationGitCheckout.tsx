import { useState } from "react";
import type { GitRepositorySummary } from "@lcode/shared";
import { GitBranchIcon, GitGraph } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { resolveGitBranchTriggerLabel } from "@/git-branch-switcher/display.js";
import { GitGraphDialog } from "@/git-graph/GitGraphDialog.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

export function ConversationGitCheckout({
  summary,
  workspacePath,
  workspaceIdentity,
  workspaceRemoteSessionId,
}: {
  summary: GitRepositorySummary;
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
}) {
  const { intl } = useLCodeIntl();
  const [graphOpen, setGraphOpen] = useState(false);
  const graphLabel = intl.formatMessage({ id: "gitGraph.menuAction" });
  const branchLabel = resolveGitBranchTriggerLabel({
    headRefType: summary.headRefType,
    currentBranchName: summary.branchName,
    detachedLabel: intl.formatMessage({ id: "git.head.detached" }),
    fallbackLabel: intl.formatMessage({ id: "git.branchSwitcher.label" }),
  });
  // 已有会话读取自身检出分支，避免从共享目录切换分支而改动同目录的其他会话。
  return (
    <div
      className="flex min-h-8 min-w-0 items-center gap-2 px-2 text-ui-base"
      data-testid="git-status-checkout"
    >
      <GitBranchIcon className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate" title={branchLabel}>
        {branchLabel}
      </span>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={graphLabel}
        title={graphLabel}
        onClick={() => setGraphOpen(true)}
      >
        <GitGraph className="size-4" />
      </Button>
      <GitGraphDialog
        open={graphOpen}
        onOpenChange={setGraphOpen}
        workspacePath={workspacePath}
        workspaceIdentity={workspaceIdentity}
        workspaceRemoteSessionId={workspaceRemoteSessionId}
      />
    </div>
  );
}
