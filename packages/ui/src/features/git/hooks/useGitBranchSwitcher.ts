import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  GitBranchMutationResult,
  GitLocalBranch,
  GitLocalBranchListResult,
  GitRepositorySummary,
} from "@lcode/shared";
import { toast } from "@/components/ui/toast.js";
import {
  buildGitBranchAutoCommitMessage,
  resolveGitBranchSuccessMessageId,
} from "@/features/git/branch-switcher/display.js";
import {
  buildGitBranchSwitchAssistState,
  hasGitCommitIdentity,
  type GitBranchSwitchAssistDialogStep,
  type GitBranchSwitchAssistState,
} from "@/features/git/branch-switcher/switchAssist.js";
import { useWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useGitBranchMutationFailure } from "./useGitBranchMutationFailure.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";
import { logger } from "@/shared/lib/logger.js";

interface UseGitBranchSwitcherOptions {
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  // gitSummary 是 HEAD 的真实来源(由文件 watcher 实时回灌)。传入它的当前分支/HEAD 类型，
  // 用于在底层 HEAD 变化时丢弃可能过期的本地分支快照。
  currentBranchName: string | null;
  headRefType: GitRepositorySummary["headRefType"];
  onRefreshGit: () => void;
  onSelectOccupiedBranch?: (branch: GitLocalBranch) => Promise<boolean>;
  onSelectCurrentBranch?: () => void;
  onBranchSwitched?: () => void | Promise<void>;
}

export function useGitBranchSwitcher({
  workspacePath,
  workspaceIdentity,
  workspaceRemoteSessionId,
  currentBranchName,
  headRefType,
  onRefreshGit,
  onSelectOccupiedBranch,
  onSelectCurrentBranch,
  onBranchSwitched,
}: UseGitBranchSwitcherOptions) {
  const { gitService } = useWorkspaceServices(
    workspacePath,
    workspaceRemoteSessionId,
    workspaceIdentity,
  );
  const scope = useMemo(
    () => ({ workspacePath, workspaceIdentity, workspaceRemoteSessionId, gitService }),
    [workspacePath, workspaceIdentity, workspaceRemoteSessionId, gitService],
  );
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const mutationScope = useRef<typeof scope | null>(null);
  const { intl } = useLCodeIntl();
  const notifyMutationFailure = useGitBranchMutationFailure();
  const [open, setOpen] = useState(false);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [createBranchName, setCreateBranchName] = useState("");
  const [commitMessage, setCommitMessage] = useState("");
  const [commitError, setCommitError] = useState<string | null>(null);
  const [switchAssistStep, setSwitchAssistStep] = useState<GitBranchSwitchAssistDialogStep | null>(
    null,
  );
  const [switchAssistState, setSwitchAssistState] = useState<GitBranchSwitchAssistState | null>(
    null,
  );
  const [branchesResult, setBranchesResult] = useState<GitLocalBranchListResult | null>(null);
  const [loadingBranches, setLoadingBranches] = useState(false);
  const [mutationPending, setMutationPending] = useState(false);
  const notifyRequestError = useCallback(
    (error: unknown) => {
      const message = getErrorMessage(error);
      logger.warn("[GitBranchSwitcher] 分支请求失败", { workspacePath, error: message });
      toast(
        intl.formatMessage({ id: "git.branchSwitcher.error.requestFailed" }, { error: message }),
      );
    },
    [intl, workspacePath],
  );

  const resetSwitchAssistState = useCallback(() => {
    setSwitchAssistStep(null);
    setSwitchAssistState(null);
    setCommitMessage("");
    setCommitError(null);
  }, []);

  const loadBranches = useCallback(async () => {
    setLoadingBranches(true);

    try {
      const nextResult = await gitService.getLocalBranches({ workspacePath, workspaceIdentity });
      if (scopeRef.current !== scope) return;
      setBranchesResult(nextResult);
    } catch (error: unknown) {
      if (scopeRef.current !== scope) return;
      notifyRequestError(error);
    } finally {
      if (scopeRef.current === scope) setLoadingBranches(false);
    }
  }, [gitService, workspacePath, workspaceIdentity, scope, notifyRequestError]);

  useEffect(() => {
    setOpen(false);
    setCreateDialogOpen(false);
    setCreateBranchName("");
    setBranchesResult(null);
    setMutationPending(false);
    setLoadingBranches(false);
    resetSwitchAssistState();
  }, [
    resetSwitchAssistState,
    workspacePath,
    workspaceIdentity,
    workspaceRemoteSessionId,
    gitService,
  ]);

  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    // 关键业务逻辑：gitSummary 的 HEAD 一旦变化(例如外部命令切分支、watcher 实时回灌)，
    // 就丢弃上一次展开下拉框时缓存的本地分支快照，让底部分支标签回落到 gitSummary.branchName。
    // 否则 branchesResult.currentBranchName 的旧值会长期遮挡真实分支名，出现“切了不变”。
    // 注意：这里只重置本地 UI state，不触发任何刷新 / RPC，避免重新引入 refresh<->watcher 自激回路。
    if (openRef.current) return;
    setBranchesResult(null);
  }, [currentBranchName, headRefType]);

  useEffect(() => {
    // 分支列表每次展开都重新读取，避免切换成功后还复用旧快照。
    if (open) void loadBranches();
  }, [loadBranches, open]);

  const prepareSwitchAssistState = useCallback(
    async (result: GitBranchMutationResult): Promise<boolean> => {
      const nextSwitchAssistState = await buildGitBranchSwitchAssistState({
        gitService,
        workspacePath,
        workspaceIdentity,
        result,
      });
      // 同路径换 Host 后，旧预览不能重新打开表单并交给新 Host 执行。
      if (scopeRef.current !== scope) return true;
      if (!nextSwitchAssistState) return false;
      // overwrite 型阻塞转成“失败卡片 -> 提交 -> 自动重试切换”，让用户先看到受影响文件。
      setOpen(false);
      setCreateDialogOpen(false);
      setCommitError(null);
      setCommitMessage("");
      setSwitchAssistState(nextSwitchAssistState);
      setSwitchAssistStep("blocked");
      return true;
    },
    [gitService, workspacePath, workspaceIdentity, scope],
  );

  const handleMutationResult = useCallback(
    async (result: GitBranchMutationResult, actionLabel: string) => {
      if (!result.ok) {
        logger.warn("[GitBranchSwitcher] 分支变更被阻塞", {
          workspacePath,
          action: result.action,
          branchName: result.branchName,
          issues: result.issues.map((issue) => issue.code),
        });
        if (await prepareSwitchAssistState(result)) {
          return;
        }
        notifyMutationFailure(result);
        return;
      }

      const successMessageId = resolveGitBranchSuccessMessageId(result);
      if (successMessageId && result.branchName) {
        toast(intl.formatMessage({ id: successMessageId }, { branchName: result.branchName }));
      }

      logger.info(`[GitBranchSwitcher] ${actionLabel}成功`, {
        workspacePath,
        branchName: result.branchName,
        action: result.action,
        didChange: result.didChange,
        created: result.created,
      });

      setOpen(false);
      setCreateDialogOpen(false);
      setCreateBranchName("");
      resetSwitchAssistState();
      setBranchesResult((current) =>
        current
          ? {
              ...current,
              currentBranchName: result.summary.branchName,
              headRefType: result.summary.headRefType,
              branches: current.branches.map((branch) => ({
                ...branch,
                isCurrent:
                  result.summary.branchName !== null && branch.name === result.summary.branchName,
              })),
            }
          : current,
      );
      // 关键业务逻辑：只有真正发生分支变更时才刷新全局 Git 状态并通知会话同步源目录基准。
      if (result.didChange || result.created) {
        onRefreshGit();
        await onBranchSwitched?.();
      }
    },
    [
      intl,
      notifyMutationFailure,
      onBranchSwitched,
      onRefreshGit,
      prepareSwitchAssistState,
      resetSwitchAssistState,
      workspacePath,
    ],
  );

  const switchBranch = useCallback(
    async (targetBranchName: string) => {
      if (mutationScope.current === scope) return;
      mutationScope.current = scope;
      setOpen(false);
      setMutationPending(true);
      try {
        const branch = branchesResult?.branches.find((value) => value.name === targetBranchName);
        if (branch?.isCurrent && onSelectCurrentBranch) {
          onSelectCurrentBranch();
          return;
        }
        // 已被其他工作树检出的分支无法直接 git switch；草稿优先复用同项目工作树，否则明确提示占用。
        if (branch && !branch.isCurrent && branch.checkedOutPath) {
          if (onSelectOccupiedBranch && (await onSelectOccupiedBranch(branch))) return;
          toast(intl.formatMessage({ id: "git.branchSwitcher.error.branchInOtherWorktree" }));
          return;
        }
        const result = await gitService.switchBranch({
          workspacePath,
          workspaceIdentity,
          targetBranchName,
        });
        if (scopeRef.current !== scope) return;
        await handleMutationResult(result, "切换分支");
      } catch (error: unknown) {
        if (scopeRef.current !== scope) return;
        notifyRequestError(error);
      } finally {
        if (scopeRef.current === scope) {
          mutationScope.current = null;
          setMutationPending(false);
        }
      }
    },
    [
      gitService,
      handleMutationResult,
      intl,
      notifyRequestError,
      onSelectCurrentBranch,
      onSelectOccupiedBranch,
      workspacePath,
      workspaceIdentity,
      scope,
      branchesResult,
    ],
  );

  const createBranchAndSwitch = useCallback(async () => {
    if (mutationScope.current === scope) return;
    const branchName = createBranchName.trim();
    if (branchName.length === 0) {
      toast(intl.formatMessage({ id: "git.branchSwitcher.error.invalidBranchName" }));
      return;
    }
    mutationScope.current = scope;
    setMutationPending(true);

    try {
      const result = await gitService.createBranchAndSwitch({
        workspacePath,
        workspaceIdentity,
        branchName,
      });
      if (scopeRef.current !== scope) return;
      await handleMutationResult(result, "创建并切换分支");
    } catch (error: unknown) {
      if (scopeRef.current !== scope) return;
      notifyRequestError(error);
    } finally {
      if (scopeRef.current === scope) {
        mutationScope.current = null;
        setMutationPending(false);
      }
    }
  }, [
    createBranchName,
    gitService,
    handleMutationResult,
    intl,
    workspacePath,
    workspaceIdentity,
    scope,
    notifyRequestError,
  ]);

  const openSwitchCommitDialog = useCallback(() => {
    setCommitError(null);
    setSwitchAssistStep("commit");
  }, []);

  const commitAndSwitchBranch = useCallback(async () => {
    if (!switchAssistState || mutationScope.current === scope) {
      return;
    }

    if (!hasGitCommitIdentity(switchAssistState.identity)) {
      setCommitError(
        intl.formatMessage({
          id: "git.branchSwitcher.commitDialog.identityMissing",
        }),
      );
      return;
    }

    const nextCommitMessage =
      commitMessage.trim() || buildGitBranchAutoCommitMessage(switchAssistState.targetBranchName);

    setCommitError(null);
    mutationScope.current = scope;
    setMutationPending(true);

    try {
      const result = await gitService.commitAndSwitchBranch({
        workspacePath,
        workspaceIdentity,
        message: nextCommitMessage,
        paths: switchAssistState.stagePaths,
        targetBranchName: switchAssistState.targetBranchName,
        expectedState: switchAssistState.expectedState,
      });
      if (scopeRef.current !== scope) return;
      onRefreshGit();
      // 提交已成功，切换失败也关闭旧提交表单；只报告切换结果，不重新执行提交。
      resetSwitchAssistState();
      if (result.switchResult?.ok)
        await handleMutationResult(result.switchResult, "提交后切换分支");
      else {
        toast(
          intl.formatMessage(
            { id: "git.files.commitCompleted" },
            { hash: result.commit.commitHash.slice(0, 8) },
          ),
        );
        if (result.switchResult) notifyMutationFailure(result.switchResult);
        if (result.warning) toast(result.warning);
      }
    } catch (error: unknown) {
      if (scopeRef.current !== scope) return;
      const message = getErrorMessage(error);
      logger.warn("[GitBranchSwitcher] 提交并切换分支失败", {
        workspacePath,
        targetBranchName: switchAssistState.targetBranchName,
        error: message,
      });
      setCommitError(
        intl.formatMessage(
          { id: "git.branchSwitcher.commitDialog.error.requestFailed" },
          { error: message },
        ),
      );
    } finally {
      if (scopeRef.current === scope) {
        mutationScope.current = null;
        setMutationPending(false);
      }
    }
  }, [
    commitMessage,
    gitService,
    handleMutationResult,
    intl,
    onRefreshGit,
    resetSwitchAssistState,
    notifyMutationFailure,
    switchAssistState,
    workspacePath,
    workspaceIdentity,
    scope,
  ]);

  return {
    open,
    setOpen,
    createDialogOpen,
    setCreateDialogOpen,
    createBranchName,
    setCreateBranchName,
    commitMessage,
    setCommitMessage,
    commitError,
    switchAssistStep,
    switchAssistState,
    branchesResult,
    loadingBranches,
    refreshBranches: loadBranches,
    mutationPending,
    switchBranch,
    createBranchAndSwitch,
    openSwitchCommitDialog,
    closeSwitchAssistDialog: resetSwitchAssistState,
    commitAndSwitchBranch,
  };
}
