import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, FileDiff, GitBranch, RefreshCw } from "lucide-react";
import type { TeamRoomProjectBinding } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { useWorkspaceServicesResolution } from "@/shared/hooks/useWorkspaceServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { logger } from "@/shared/lib/logger.js";

interface GitCardSnapshot {
  isRepository: boolean;
  branchName: string | null;
  changedCount: number;
  ahead: number;
  behind: number;
}

export function TeamRoomGitCard({ project }: { project: TeamRoomProjectBinding | null }) {
  const { intl } = useLCodeIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);
  const workspacePath = project?.workspacePath;
  const workspaceIdentity = project?.workspaceIdentity;
  const resolution = useWorkspaceServicesResolution(
    workspacePath,
    project?.remoteSessionId,
    workspaceIdentity,
  );
  const [gitState, setGitState] = useState<GitCardSnapshot | null>(null);
  const [loading, setLoading] = useState(false);

  const loadGit = useCallback(async () => {
    const gitService = resolution.services.gitService;
    if (!workspacePath || !resolution.rpcReady || !gitService?.getRepositorySummary) {
      setGitState(null);
      return;
    }
    setLoading(true);
    try {
      const req = {
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
      };
      const summary = await gitService.getRepositorySummary(req);
      if (!summary.isRepository) {
        setGitState({
          isRepository: false,
          branchName: null,
          changedCount: 0,
          ahead: 0,
          behind: 0,
        });
        return;
      }
      let changedCount = 0;
      if (gitService.getChanges) {
        const [unstaged, staged] = await Promise.all([
          gitService.getChanges({ ...req, sourceId: "unstaged" }),
          gitService.getChanges({ ...req, sourceId: "staged" }),
        ]);
        changedCount = new Set([...unstaged.map((c) => c.path), ...staged.map((c) => c.path)]).size;
      }
      setGitState({
        isRepository: true,
        branchName: summary.branchName,
        changedCount,
        ahead: summary.ahead,
        behind: summary.behind,
      });
    } catch (gitUnavailable) {
      // Git 不可用或远端工作区未就绪时降级隐藏，不阻断群聊右侧面板。
      logger.debug("[team-chat] git card unavailable", gitUnavailable);
      setGitState(null);
    } finally {
      setLoading(false);
    }
  }, [resolution.rpcReady, resolution.services.gitService, workspaceIdentity, workspacePath]);

  useEffect(() => {
    void loadGit();
  }, [loadGit]);

  if (!project || !gitState) return null;

  return (
    <div
      data-testid="team-room-git-card"
      className="rounded-lg border border-border bg-background p-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-ui-xs font-semibold text-foreground">
          <GitBranch className="size-3.5 text-emerald-600 dark:text-emerald-400" />
          {t("teamChat.room.gitCardTitle")}
        </span>
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("teamChat.room.gitRefresh")}
          disabled={loading}
          onClick={() => void loadGit()}
          className="h-6 w-6 p-0 text-foreground-muted hover:text-foreground"
        >
          <RefreshCw className={`size-3 ${loading ? "animate-spin" : ""}`} />
        </Button>
      </div>
      {!gitState.isRepository ? (
        <div className="mt-1 text-ui-xs text-foreground-muted">{t("teamChat.room.gitNotRepo")}</div>
      ) : (
        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-ui-xs">
          <span
            data-testid="team-room-git-branch"
            className="rounded bg-surface-subtle px-1.5 py-0.5 font-mono text-foreground"
          >
            {gitState.branchName ?? "HEAD"}
          </span>
          {gitState.changedCount > 0 ? (
            <span
              data-testid="team-room-git-changes"
              className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 font-medium text-amber-700 dark:text-amber-300"
            >
              <FileDiff className="size-3" />
              {t("teamChat.room.gitChangedFiles", { count: gitState.changedCount })}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="size-3" />
              {t("teamChat.room.gitClean")}
            </span>
          )}
          {gitState.ahead > 0 || gitState.behind > 0 ? (
            <span className="text-foreground-muted">
              ↑{gitState.ahead} ↓{gitState.behind}
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
}
