import { memo, useCallback, useState } from "react";
import {
  TID_V4_WORKSPACE_HOOK_PENDING_BANNER,
  TID_V4_WORKSPACE_HOOK_PENDING_DISMISS,
  TID_V4_WORKSPACE_HOOK_PENDING_REVIEW,
} from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { setPendingSettingsSectionIntent } from "@/features/settings/shell/model/settingsNavigation.js";
import { logger } from "@/shared/lib/logger.js";
import { runUserAction } from "@/shared/lib/userActionTelemetry.js";
import { useOptionalTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import {
  findWorkspaceHookCommandBinding,
  useWorkspaceHookReviewStore,
  type WorkspaceHookCommandBinding,
} from "@/features/settings/plugins-mcp/store/workspaceHookReviewStore.js";
import { sendWorkspaceHookCommand } from "@/features/settings/plugins-mcp/workspaceHookReviewCommands.js";

/**
 * 软门禁 dismiss store：轻量模块级 Map。
 * 幂等 key = sessionId + bundleDigest；bundle 变化后提示条重新出现。
 * 不落盘——刷新或重载后重新提示，符合「用户应该知道」的产品语义。
 */
class WorkspaceHookPendingDismissStore {
  private dismissed = new Set<string>();

  /** 标记某个 session+bundle 组合已 dismiss */
  dismiss(sessionId: string, bundleDigest: string): void {
    this.dismissed.add(this.key(sessionId, bundleDigest));
  }

  /** 查询是否已 dismiss */
  isDismissed(sessionId: string, bundleDigest: string): boolean {
    return this.dismissed.has(this.key(sessionId, bundleDigest));
  }

  /** 清空全部 dismiss 记录（测试用） */
  clear(): void {
    this.dismissed.clear();
  }

  private key(sessionId: string, bundleDigest: string): string {
    return `${sessionId}:${bundleDigest}`;
  }
}

const workspaceHookPendingDismissStore = new WorkspaceHookPendingDismissStore();

interface WorkspaceHookAdmissionInfo {
  pendingCount: number;
  bundleDigest: string;
  workspaceIdentity?: string;
}

interface WorkspaceHookPendingBannerProps {
  sessionId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  admission: WorkspaceHookAdmissionInfo | null;
}

/**
 * 软门禁常驻提示条。
 *
 * 当 snapshot.workspaceHookAdmission.pendingCount > 0 时显示，提供 [去审核] 与 [忽略]。
 * - [去审核]：打开设置页 Hooks 分区 + 发送 requestWorkspaceHookReview 命令。
 *   命令发送失败不阻断导航（容错，logger 记 warn）。
 * - [忽略]：renderer 本地 dismiss，幂等 key = sessionId + bundleDigest。
 */
export const WorkspaceHookPendingBanner = memo(function WorkspaceHookPendingBanner({
  sessionId,
  workspacePath,
  workspaceIdentity,
  admission,
}: WorkspaceHookPendingBannerProps) {
  const { intl } = useLCodeIntl();
  const openSettingsTab = useOptionalTabStore((state) => state.openSettingsTab);
  const commandBindings = useWorkspaceHookReviewStore((state) => state.commandBindings);
  const [, setDismissRevision] = useState(0);

  const handleReview = useCallback(() => {
    const scopeKey = workspaceIdentity?.trim() || workspacePath;
    // 修复依据：同时携带目标工作区 scopeKey，即使 requestWorkspaceHookReview 暂不可用也能直接定位到对应工作区。
    setPendingSettingsSectionIntent("hooks", { pluginScopeKey: scopeKey });
    openSettingsTab?.();

    // 优先命中当前 session 的 commandBinding，避免同工作区多会话时误发到其他 session 通道。
    const binding =
      commandBindings[sessionId] ??
      findWorkspaceHookCommandBinding(commandBindings, workspacePath, workspaceIdentity);
    if (binding && admission) {
      const payload = {
        sessionId,
        workspaceIdentity: admission.workspaceIdentity ?? workspaceIdentity ?? workspacePath,
        bundleDigest: admission.bundleDigest,
        ...(binding.remoteSessionId ? { remoteSessionId: binding.remoteSessionId } : {}),
      };
      void sendWorkspaceHookCommand(
        binding as Pick<WorkspaceHookCommandBinding, "sendCommand" | "onCommandSettled">,
        sessionId,
        "requestWorkspaceHookReview",
        payload,
      ).catch((error) => {
        // 命令发送失败不阻断导航（容错）——用户已到达设置页，可手动操作。
        logger.warn("[workspace-hook-pending] requestWorkspaceHookReview 发送失败", {
          sessionId,
          bundleDigest: admission.bundleDigest,
          error,
        });
      });
    }
  }, [admission, commandBindings, openSettingsTab, sessionId, workspaceIdentity, workspacePath]);

  const handleDismiss = useCallback(() => {
    if (admission) {
      runUserAction({
        input: { featureId: "conversation.blocking.hook", action: "dismiss", trigger: "button" },
        operation: () => {
          workspaceHookPendingDismissStore.dismiss(sessionId, admission.bundleDigest);
          // Bug 原因：模块级 Set 的写入不属于 React 状态，memo 组件不会重渲染。
          setDismissRevision((revision) => revision + 1);
        },
        completed: { resultSource: "local_commit" },
        failureStage: "hook_dismiss",
      });
    }
  }, [admission, sessionId]);

  if (!admission || admission.pendingCount <= 0) {
    return null;
  }

  // 幂等 dismiss 检查：同 bundle 已 dismiss 则隐藏
  if (workspaceHookPendingDismissStore.isDismissed(sessionId, admission.bundleDigest)) {
    return null;
  }

  return (
    <div
      role="status"
      data-testid={TID_V4_WORKSPACE_HOOK_PENDING_BANNER}
      className="mb-3 flex w-full shrink-0 flex-wrap items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-ui-base text-foreground backdrop-blur-md"
    >
      <p className="min-w-0 flex-1">
        {intl.formatMessage(
          { id: "chat.workspaceHookPending.message" },
          { count: admission.pendingCount },
        )}
      </p>
      <Button
        type="button"
        size="sm"
        data-testid={TID_V4_WORKSPACE_HOOK_PENDING_REVIEW}
        className="shrink-0"
        onClick={handleReview}
      >
        {intl.formatMessage({ id: "chat.workspaceHookPending.review" })}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-testid={TID_V4_WORKSPACE_HOOK_PENDING_DISMISS}
        className="shrink-0 text-foreground-subtle"
        onClick={handleDismiss}
      >
        {intl.formatMessage({ id: "chat.workspaceHookPending.dismiss" })}
      </Button>
    </div>
  );
});
