import { useState } from "react";
import type { GitRepositorySummary } from "@lcode/shared";
import { GitBranchIcon, GitGraph } from "lucide-react";
import { TooltipButton } from "@/components/controls/TooltipButton.js";
import { GitBranchSwitcher } from "@/features/git/branch-switcher/GitBranchSwitcher.js";
import { resolveGitBranchTriggerLabel } from "@/features/git/branch-switcher/display.js";
import { GitGraphDialog } from "@/features/git/graph/GitGraphDialog.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export interface ConversationBranchSwitchConfig {
  allow: boolean;
  disabled: boolean;
  onSwitched?: () => void | Promise<void>;
}

export function ConversationGitCheckout({
  summary,
  workspacePath,
  workspaceIdentity,
  workspaceRemoteSessionId,
  dirtyFileCount = 0,
  onRefreshGit,
  branchSwitch,
}: {
  summary: GitRepositorySummary;
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  dirtyFileCount?: number;
  onRefreshGit?: () => void;
  branchSwitch?: ConversationBranchSwitchConfig;
}) {
  const { intl } = useLCodeIntl();
  const [graphOpen, setGraphOpen] = useState(false);
  // 源目录非只读会话允许直接切分支（受 CheckoutCoordinator 独占写锁保护），
  // 切换成功后同步当前会话 source_checkout；工作树/工作集/只读副屏会话继续只读展示。
  if (branchSwitch?.allow && summary.isRepository && onRefreshGit) {
    return (
      <GitBranchSwitcher
        workspacePath={workspacePath}
        workspaceIdentity={workspaceIdentity}
        workspaceRemoteSessionId={workspaceRemoteSessionId}
        gitSummary={summary}
        dirtyFileCount={dirtyFileCount}
        onRefreshGit={onRefreshGit}
        onBranchSwitched={branchSwitch.onSwitched}
        disabled={branchSwitch.disabled}
        className="w-full px-0 pt-0"
        triggerClassName="h-7.5 w-full justify-start rounded-lg px-2 text-ui-sm font-normal text-foreground"
        popoverSide="left"
      />
    );
  }
  const graphLabel = intl.formatMessage({ id: "gitGraph.menuAction" });
  const branchLabel = resolveGitBranchTriggerLabel({
    headRefType: summary.headRefType,
    currentBranchName: summary.branchName,
    detachedLabel: intl.formatMessage({ id: "git.head.detached" }),
    fallbackLabel: intl.formatMessage({ id: "git.branchSwitcher.label" }),
  });
  return (
    <div
      className="flex min-h-7.5 min-w-0 items-center gap-2 px-2 text-ui-sm text-foreground"
      data-testid="git-status-checkout"
    >
      <GitBranchIcon className="size-3.5 shrink-0 text-foreground-subtle" />
      <span className="min-w-0 flex-1 truncate" title={branchLabel}>
        {branchLabel}
      </span>
      <TooltipButton
        type="button"
        size="icon-sm"
        variant="ghost"
        className="text-foreground-subtle hover:text-foreground"
        aria-label={graphLabel}
        hint={graphLabel}
        onClick={() => setGraphOpen(true)}
      >
        <GitGraph className="size-3.5" />
      </TooltipButton>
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
