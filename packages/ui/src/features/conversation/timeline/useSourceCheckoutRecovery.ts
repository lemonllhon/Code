import { useCallback, useMemo } from "react";
import type { IGitService } from "@lcode/services";
import type {
  CommandAck,
  CommandPayloadMap,
  CommandType,
  ConversationSnapshot,
  SessionErrorInfo,
} from "@lcode/shared/lcode-protocol-v4";
import type { LCodeUiError } from "@/shared/lib/lcodeUiError.js";
import { toast } from "@/components/ui/toast.js";
import { resolveGitBranchSuccessMessageId } from "@/features/git/branch-switcher/display.js";
import type { SourceCheckoutRecoveryHandlers } from "@/features/git/branch-switcher/SourceCheckoutRecoveryActions.js";
import type { ConversationBranchSwitchConfig } from "./ConversationGitCheckout.js";
import { useGitBranchMutationFailure } from "@/features/git/hooks/useGitBranchMutationFailure.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";

export function useSourceCheckoutRecovery({
  sessionId,
  snapshot,
  readOnly,
  selectionSideChat,
  workspacePath,
  workspaceIdentity,
  gitService,
  dispatchCommand,
  onRefreshGit,
  onDismissError,
}: {
  sessionId: string | null;
  snapshot: ConversationSnapshot | null;
  readOnly: boolean;
  selectionSideChat: boolean;
  workspacePath: string;
  workspaceIdentity?: string;
  gitService: IGitService;
  dispatchCommand: <T extends CommandType>(
    type: T,
    payload: CommandPayloadMap[T],
    targetSessionId: string,
  ) => Promise<CommandAck>;
  onRefreshGit: () => void;
  onDismissError: () => void;
}) {
  const enabled = Boolean(
    sessionId &&
    !readOnly &&
    !selectionSideChat &&
    !snapshot?.executionWorkspace?.executionBindingId &&
    !snapshot?.executionWorkspace?.executionSetRef,
  );
  const { intl } = useLCodeIntl();
  const notifyFailure = useGitBranchMutationFailure();

  const adopt = useCallback(
    async (notifySuccess: boolean) => {
      if (!sessionId) return;
      try {
        const ack = await dispatchCommand("adoptSourceCheckout", {}, sessionId);
        if (ack.status !== "accepted" && ack.status !== "noop") {
          const reason = ack.message ?? ack.reasonCode ?? ack.status;
          toast(
            intl.formatMessage({ id: "chat.error.sourceCheckoutAdoptFailed" }, { error: reason }),
          );
          return;
        }
        onRefreshGit();
        onDismissError();
        if (notifySuccess) toast(intl.formatMessage({ id: "chat.error.sourceCheckoutAdopted" }));
      } catch (error) {
        toast(
          intl.formatMessage(
            { id: "chat.error.sourceCheckoutAdoptFailed" },
            { error: getErrorMessage(error) },
          ),
        );
      }
    },
    [dispatchCommand, intl, onDismissError, onRefreshGit, sessionId],
  );

  const onAdoptAfterSwitch = useCallback(() => adopt(false), [adopt]);
  const onAdoptFromBanner = useCallback(() => adopt(true), [adopt]);

  const onSwitchBack = useCallback(
    async (targetBranchName: string) => {
      try {
        const result = await gitService.switchBranch({
          workspacePath,
          workspaceIdentity,
          targetBranchName,
        });
        if (!result.ok) {
          notifyFailure(result);
          return;
        }
        const successMessageId = resolveGitBranchSuccessMessageId(result);
        if (successMessageId && result.branchName) {
          toast(intl.formatMessage({ id: successMessageId }, { branchName: result.branchName }));
        }
        onRefreshGit();
        onDismissError();
      } catch (error) {
        toast(
          intl.formatMessage(
            { id: "git.branchSwitcher.error.requestFailed" },
            { error: getErrorMessage(error) },
          ),
        );
      }
    },
    [
      gitService,
      intl,
      notifyFailure,
      onDismissError,
      onRefreshGit,
      workspaceIdentity,
      workspacePath,
    ],
  );

  const bannerRecovery = useMemo<SourceCheckoutRecoveryHandlers | undefined>(
    () => (enabled ? { onSwitchBack, onAdoptCurrent: onAdoptFromBanner } : undefined),
    [enabled, onAdoptFromBanner, onSwitchBack],
  );
  const canStop = Boolean(snapshot?.control.canStop);
  const branchSwitch = useMemo<ConversationBranchSwitchConfig>(
    () => ({
      allow: enabled,
      disabled: canStop,
      onSwitched: enabled ? onAdoptAfterSwitch : undefined,
    }),
    [canStop, enabled, onAdoptAfterSwitch],
  );

  return { bannerRecovery, branchSwitch };
}

export function createSessionErrorKey(
  sessionId: string | null | undefined,
  error: SessionErrorInfo,
): string {
  return [
    sessionId?.trim() || "draft",
    error.code,
    error.at,
    error.message,
    error.traceId ?? "",
    error.detail ?? "",
  ].join(":");
}

export function toComposerUiError(
  sessionId: string | null | undefined,
  error: SessionErrorInfo,
): LCodeUiError {
  return {
    code: error.code,
    message: error.message,
    ...(error.traceId ? { traceId: error.traceId } : {}),
    ...(error.detail ? { detail: error.detail } : {}),
    ...(error.underlyingErrorMessage
      ? { underlyingErrorMessage: error.underlyingErrorMessage }
      : {}),
    ...(error.underlyingErrorDetail ? { underlyingErrorDetail: error.underlyingErrorDetail } : {}),
    // V4 snapshot 已携带安全归因；此处透传归因字段，保证错误按安全归因聚类。
    ...(error.attribution ? { attribution: error.attribution } : {}),
    ...(sessionId ? { taskId: sessionId } : {}),
  };
}
