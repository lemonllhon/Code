import { useState, type ReactNode } from "react";
import { useWorktreeTask } from "@/features/worktree/hooks/useWorktreeTask.js";
import {
  canDetachMissingWorkspace,
  isExternalHistoryDeletionConfirmed,
} from "@/features/worktree/model/worktreeSidebar.js";
import { useOptionalTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import { isWorkspaceReadOnly } from "@/features/app-shell/store/tabStore.js";
import { useWorkspaceServicesResolution } from "@/shared/hooks/useWorkspaceServices.js";
import { useOpenCommitReview } from "@/features/git/hooks/useCommitReviewNavigation.js";
import { useReviewDiffNavigation } from "@/features/git/hooks/useReviewDiffNavigation.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { WorktreeArchiveControl } from "./WorktreeArchiveControl.js";
import { WorktreeSnapshotSummary } from "./WorktreeIntegrationEvidence.js";
import { WorktreeReadStatus } from "./WorktreeReadStatus.js";
import { useOpenWorktreeSettings } from "@/features/settings/worktree-git/hooks/useOpenWorktreeSettings.js";
import { commitMergeState } from "@/features/git/action-menu/commitMergeState.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";
import { useReviewWorkspaceState } from "@/features/git/hooks/useReviewWorkspaceState.js";
import { useWorktreeSessionAvailability } from "@/features/worktree/hooks/useWorktreeSessionAvailability.js";
import { WorktreeDiscardControl } from "./WorktreeDiscardControl.js";
import { RuntimeEnvironmentDetails } from "./RuntimeEnvironmentDetails.js";
import type { WorktreeBinding } from "@lcode/services";
import { WorktreeDetailsTable, WorktreeDetailsRow } from "./WorktreeDetailsTable.js";
import { ReviewDetails } from "@/features/git/action-menu/ReviewDetails.js";
import { WorktreeCreationRecovery } from "./WorktreeCreationRecovery.js";

export function WorktreeManagementActions({
  workspacePath,
  workspaceIdentity,
  workspaceRemoteSessionId,
  sessionId,
  bindingId,
  busy,
  revision,
  renderContent,
  onHideReview,
  onShowReview,
  defaultOpen = false,
  defaultDeleteOpen = false,
  onSelectSession,
  onWorktreeDeleted,
  showEnvironment = true,
  nameEditor,
  environmentAction,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  sessionId?: string;
  bindingId?: string;
  busy: boolean;
  revision?: string;
  renderContent?: (content: ReactNode) => ReactNode;
  onHideReview?: () => void;
  onShowReview?: () => void;
  defaultOpen?: boolean;
  defaultDeleteOpen?: boolean;
  onSelectSession?: (sessionId: string) => void;
  onWorktreeDeleted?: (binding: WorktreeBinding) => void;
  showEnvironment?: boolean;
  nameEditor?: ReactNode;
  environmentAction?: ReactNode;
}) {
  const { intl } = useLCodeIntl();
  const openSettings = useOpenWorktreeSettings();
  const lifecycleRevision = useWorktreeLifecycleStore(
    (state) => state.revisions[workspaceIdentity?.trim() || workspacePath] ?? 0,
  );
  const sharedReview = useReviewWorkspaceState(
    workspacePath,
    workspaceIdentity,
    sessionId ?? bindingId ?? "management",
  );
  const sessionAvailability = useWorktreeSessionAvailability(
    workspacePath,
    workspaceIdentity,
    sessionId,
    lifecycleRevision,
  );
  // 管理窗口隐藏后仍挂载；订阅原有失效/阶段版本，再读服务事实，避免合并后重开仍显示旧状态。
  const task = useWorktreeTask(
    workspacePath,
    workspaceIdentity,
    sessionId ?? null,
    `${revision ?? ""}/${lifecycleRevision}/${sharedReview.snapshot.fieldRevisions.integrationId}/${sharedReview.snapshot.fieldRevisions.worktreeView}`,
    // 管理详情显式指定 binding 时优先精确读取，不能再按会话别名推导另一份绑定。
    bindingId,
  );
  const [, setOpen] = useState(defaultOpen);
  const [acknowledged, setAcknowledged] = useState(false);
  const hide = onHideReview ?? (() => setOpen(false));
  const navigation = useReviewDiffNavigation(
    JSON.stringify([workspaceIdentity?.trim() || workspacePath, sessionId, "management"]),
    hide,
    onShowReview ?? (() => setOpen(true)),
  );
  const openReview = useOpenCommitReview(
    workspacePath,
    workspaceIdentity,
    sessionId,
    onSelectSession,
  );
  const { binding, operation, worktreeService } = task;
  const readOnly = useOptionalTabStore((state) =>
    isWorkspaceReadOnly(
      state,
      binding?.originalWorkspacePath ?? workspacePath,
      binding ? binding.originalWorkspaceIdentity : workspaceIdentity,
    ),
  );
  const { rpcReady } = useWorkspaceServicesResolution(
    workspacePath,
    workspaceRemoteSessionId,
    workspaceIdentity,
  );
  if (!binding || !worktreeService) {
    const content = (
      <WorktreeReadStatus loading={Boolean(renderContent) && task.loading} error={task.error} />
    );
    return renderContent ? renderContent(content) : content;
  }
  const locked =
    busy || task.pending || commitMergeState(operation ?? undefined, null).sourceLocked;
  const deleted = binding.status === "deleted";
  const ownedBySet = binding.ownerRef?.kind === "executionSet";
  const detach = canDetachMissingWorkspace(binding);
  const content = (
    <div className="space-y-3 text-ui-sm" data-testid="worktree-management-content">
      <WorktreeDetailsTable label={intl.formatMessage({ id: "settings.worktrees.details" })}>
        {nameEditor ? (
          <WorktreeDetailsRow label={intl.formatMessage({ id: "settings.worktrees.name" })}>
            {nameEditor}
          </WorktreeDetailsRow>
        ) : null}
        <WorktreeDetailsRow label={intl.formatMessage({ id: "settings.worktrees.branch" })}>
          <span className="break-all font-mono">{binding.branch}</span>
        </WorktreeDetailsRow>
        <WorktreeDetailsRow label={intl.formatMessage({ id: "settings.worktrees.directory" })}>
          <span className="break-all font-mono">{binding.workspacePath}</span>
        </WorktreeDetailsRow>
        <WorktreeDetailsRow label={intl.formatMessage({ id: "settings.worktrees.status" })}>
          {intl.formatMessage({ id: `worktree.binding.${binding.status}` })}
        </WorktreeDetailsRow>
        {environmentAction ? (
          <WorktreeDetailsRow label={intl.formatMessage({ id: "settings.environments.title" })}>
            {environmentAction}
          </WorktreeDetailsRow>
        ) : null}
      </WorktreeDetailsTable>
      <WorktreeReadStatus loading={task.pending} error={task.error ?? binding.error} />
      {!ownedBySet &&
      !binding.external &&
      ["preparing", "failed", "cancelled"].includes(binding.status) ? (
        <WorktreeCreationRecovery
          key={binding.id}
          binding={binding}
          disabled={locked}
          onSettled={() => void task.refresh()}
        />
      ) : null}
      {binding.health ? (
        <p role="status" className="text-ui-sm text-warning">
          {intl.formatMessage({ id: `worktree.health.${binding.health.kind}` })}
        </p>
      ) : null}
      {binding.external && !deleted && !detach ? (
        <p className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "worktree.flex.externalHint" })}
        </p>
      ) : null}
      {!deleted && showEnvironment ? (
        <RuntimeEnvironmentDetails
          binding={binding}
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
          workspaceRemoteSessionId={workspaceRemoteSessionId}
          sessionId={sessionAvailability === "available" ? sessionId : undefined}
          disabled={locked || ownedBySet}
          onTransferred={hide}
          onSettled={() => void task.refresh()}
        />
      ) : null}
      {binding.status === "archived" ? (
        <p role="status" className="text-foreground-subtle" data-testid="worktree-archive-success">
          {intl.formatMessage({ id: "worktree.archiveSuccess" })}
        </p>
      ) : null}
      {deleted && (!binding.external || isExternalHistoryDeletionConfirmed(binding)) ? (
        <p role="status" data-testid="worktree-discard-success">
          {intl.formatMessage({
            id: binding.external ? "worktree.detachSuccess" : "worktree.discardSuccess",
          })}
        </p>
      ) : null}
      {!ownedBySet ? (
        <Button
          type="button"
          variant="outline"
          data-testid="worktree-open-commit-review"
          disabled={
            task.pending || binding.status !== "ready" || sessionAvailability !== "available"
          }
          onClick={() => {
            navigation.clearReturn();
            hide();
            openReview();
          }}
        >
          {intl.formatMessage({ id: "git.commitWorkflow.worktree.title" })}
        </Button>
      ) : null}
      {sessionAvailability === "missing" ? (
        <p className="text-foreground-subtle" data-testid="worktree-session-missing">
          {intl.formatMessage({ id: "worktree.sessionMissing" })}
        </p>
      ) : null}
      {sessionAvailability === "error" ? (
        <p className="text-foreground-subtle">
          {intl.formatMessage({ id: "worktree.sessionReadFailed" })}
        </p>
      ) : null}
      {operation ? (
        <p role="status">
          {intl.formatMessage(
            { id: `worktree.integration.${operation.status}` },
            { branch: operation.targetBranch },
          )}
        </p>
      ) : null}
      <ReviewDetails
        title={intl.formatMessage({ id: "worktree.details.technical" })}
        testId="worktree-management-snapshot-details"
      >
        <p className="text-foreground-subtle">
          {intl.formatMessage({ id: "worktree.managementDescription" })}
        </p>
      </ReviewDetails>
      {binding.snapshot ? (
        <WorktreeDetailsTable label={intl.formatMessage({ id: "worktree.snapshotTitle" })}>
          <WorktreeDetailsRow label={intl.formatMessage({ id: "worktree.snapshotTitle" })}>
            <WorktreeSnapshotSummary
              snapshot={binding.snapshot}
              onOpenFiles={
                navigation.available
                  ? () =>
                      navigation.openDiff({
                        type: "patch",
                        title: intl.formatMessage({ id: "worktree.openOmissions" }),
                        patch: "",
                        reviewFiles: binding.snapshot?.ignoredPaths.map((path) => ({
                          path,
                          patch: "",
                        })),
                        reviewMetadataOnly: true,
                        workspacePath: binding.workspacePath,
                        workspaceIdentity: binding.workspaceIdentity,
                        workspaceRemoteSessionId,
                      })
                  : undefined
              }
            />
          </WorktreeDetailsRow>
        </WorktreeDetailsTable>
      ) : null}
      {/* 恢复失败保留 restoring journal；只判断 archived 会让用户永远失去重试入口。 */}
      {/* 协作生命周期由整组 owner 管理，重复的禁用单树按钮会掩盖实际可用入口。 */}
      {ownedBySet || deleted || binding.external || binding.status === "deleting" ? null : [
          "archived",
          "restoring",
        ].includes(binding.status) ? (
        <Button
          type="button"
          disabled={locked || ownedBySet}
          onClick={() =>
            void task.perform(() =>
              worktreeService.restore({
                bindingId: binding.id,
                requestId: binding.restoration?.requestId ?? crypto.randomUUID(),
              }),
            )
          }
        >
          {intl.formatMessage({
            id:
              binding.status === "restoring" ? "worktree.flex.continueRestore" : "worktree.restore",
          })}
        </Button>
      ) : (
        <WorktreeArchiveControl
          disabled={locked || ownedBySet || binding.status === "updating"}
          acknowledged={acknowledged}
          onChange={setAcknowledged}
          onArchive={() =>
            void task.perform(() =>
              worktreeService.archive({
                bindingId: binding.id,
                requestId: crypto.randomUUID(),
                acknowledgeIgnoredFiles: acknowledged,
              }),
            )
          }
        />
      )}
      {!ownedBySet && !deleted && (!binding.external || detach) ? (
        <WorktreeDiscardControl
          defaultOpen={defaultDeleteOpen}
          binding={binding}
          operation={operation}
          disabled={busy || task.pending || (detach && (readOnly || !rpcReady))}
          pending={task.pending}
          error={task.error}
          onDiscard={async () => {
            let deletedBinding: WorktreeBinding | undefined;
            const success = await task.perform(async () => {
              // 外部树只移除登记与同树聊天，旧 Host 不支持新确认时绝不能回退到清理 Git 目录。
              if (binding.external) {
                if (typeof worktreeService.detachMissingWorkspace !== "function")
                  throw new Error(intl.formatMessage({ id: "worktree.detachUnsupported" }));
                deletedBinding = await worktreeService.detachMissingWorkspace({
                  workspacePath: binding.originalWorkspacePath,
                  ...(binding.originalWorkspaceIdentity
                    ? { workspaceIdentity: binding.originalWorkspaceIdentity }
                    : {}),
                  bindingId: binding.id,
                  checkoutPath: binding.checkoutPath,
                  branch: binding.branch,
                  deleteHistory: true,
                });
                if (
                  deletedBinding?.id !== binding.id ||
                  !isExternalHistoryDeletionConfirmed(deletedBinding)
                )
                  throw new Error(intl.formatMessage({ id: "worktree.detachUnconfirmed" }));
                return;
              }
              deletedBinding = await worktreeService.archive({
                bindingId: binding.id,
                requestId: crypto.randomUUID(),
                discard: { branch: binding.branch, checkoutPath: binding.checkoutPath },
              });
            });
            // 完成生命周期对账后才通知返回列表，避免删除仍在途时卸载控制器或显示旧条目。
            if (success && deletedBinding?.status === "deleted")
              onWorktreeDeleted?.(deletedBinding);
            return success;
          }}
        />
      ) : null}
      <Button
        type="button"
        variant="ghost"
        disabled={task.pending}
        onClick={() => void task.refresh()}
      >
        {intl.formatMessage({ id: "worktree.refresh" })}
      </Button>
    </div>
  );
  if (renderContent) return renderContent(content);
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => openSettings({ workspacePath, workspaceIdentity, bindingId: binding.id })}
    >
      {intl.formatMessage({ id: "worktree.manage" })}
    </Button>
  );
}
