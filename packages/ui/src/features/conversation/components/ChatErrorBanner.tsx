/**
 * ChatErrorBanner — 错误提示组件
 *
 * 显示 LCode Agent 链路中的错误，带 traceId 方便排查。
 */
import { useState } from "react";
import {
  resolveWorktreeBindingHealthKind,
  TID_CHAT_ERROR_DETAILS_BUTTON,
  TID_CHAT_ERROR_BANNER,
  TID_CHAT_ERROR_HOOK_ICON,
} from "@lcode/shared";
import { AnchorIcon, CopyIcon, InfoIcon, SettingsIcon, X } from "lucide-react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { TooltipButton } from "@/components/controls/TooltipButton.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { cn } from "@/shared/lib/utils.js";
import { toast } from "@/components/ui/toast.js";
import { useFeedbackStore } from "@/features/feedback/feedbackStore.js";
import { resolveProviderBusinessErrorCode } from "@/features/settings/providers/model/providerBusinessError.js";
import {
  buildErrorCopyText,
  buildErrorFeedbackDescription,
} from "@/features/feedback/model/errorFeedbackDraft.js";
import {
  resolveSourceCheckoutError,
  sourceCheckoutErrorDetail,
} from "@/features/git/branch-switcher/sourceCheckoutError.js";
import {
  SourceCheckoutRecoveryActions,
  type SourceCheckoutRecoveryHandlers,
} from "@/features/git/branch-switcher/SourceCheckoutRecoveryActions.js";
import type { LCodeUiError } from "@/shared/lib/lcodeUiError.js";
import {
  formatRoutingErrorMessage,
  routingErrorDetail,
} from "@/features/conversation/model/chatRoutingError.js";
import {
  formatSpeedFailureErrorMessage,
  formatSuggestedSpeedLabel,
  resolveSuggestedDefaultSpeed,
  speedFailureErrorDetail,
} from "@/features/conversation/model/chatSpeedError.js";
import {
  isBlankStopResponse,
  isBooleanThinkingRequestError,
  isModelConfigMissingError,
  resolveChatErrorBannerDisplayMessage,
  shouldSuppressChatErrorBanner,
} from "@/features/conversation/model/chatErrorBannerMessage.js";

export { isBlankStopResponse, resolveChatErrorBannerDisplayMessage, shouldSuppressChatErrorBanner };

export function ChatErrorBanner({
  error,
  onRetry,
  retryLabel,
  retryDisabled,
  onDismiss,
  onOpenModelSettings,
  onSwitchToDefaultSpeed,
  sourceCheckoutRecovery,
}: {
  error: LCodeUiError;
  onRetry?: () => void;
  retryLabel?: string;
  retryDisabled?: boolean;
  onDismiss?: () => void;
  onOpenModelSettings?: () => void;
  onSwitchToDefaultSpeed?: (speed: string) => void;
  sourceCheckoutRecovery?: SourceCheckoutRecoveryHandlers;
}) {
  const { intl } = useLCodeIntl();
  const openFeedbackSubmit = useFeedbackStore((state) => state.openSubmit);
  const [detailsDialogOpen, setDetailsDialogOpen] = useState(false);
  const actionButtonClassName = "shrink-0";
  const modelConfigMissing = isModelConfigMissingError(error);
  const booleanThinkingRejected = isBooleanThinkingRequestError(error);
  const walletRejected = resolveProviderBusinessErrorCode(error) === "wallet_request_not_supported";
  const bindingHealth = resolveWorktreeBindingHealthKind(error.code);
  const checkout = modelConfigMissing || bindingHealth ? null : resolveSourceCheckoutError(error);
  const hasSetupError = Boolean(modelConfigMissing || bindingHealth || checkout);
  const routingMessage = hasSetupError ? undefined : formatRoutingErrorMessage(error, intl);
  const speedFailureMessage =
    hasSetupError || routingMessage ? undefined : formatSpeedFailureErrorMessage(error, intl);
  const suggestedDefaultSpeed =
    speedFailureMessage && onSwitchToDefaultSpeed ? resolveSuggestedDefaultSpeed(error) : undefined;
  const wrapMessage = Boolean(
    bindingHealth ||
    routingMessage ||
    isBlankStopResponse(error) ||
    error.attribution?.reasoningFailure ||
    speedFailureMessage ||
    walletRejected ||
    booleanThinkingRejected ||
    checkout,
  );
  const localizedErrorMessage =
    routingMessage ?? resolveChatErrorBannerDisplayMessage(error, intl, checkout);
  const originalDetail = routingErrorDetail(error);
  const errorDetail = checkout
    ? sourceCheckoutErrorDetail(error)
    : walletRejected
      ? [error.message, "provider_code=wallet_request_not_supported", originalDetail]
          .filter(Boolean)
          .join("\n\n")
      : booleanThinkingRejected || error.attribution?.reasoningFailure
        ? [...new Set([error.message, error.underlyingErrorMessage, originalDetail])]
            .filter(Boolean)
            .join("\n\n")
        : speedFailureMessage
          ? speedFailureErrorDetail(error, originalDetail)
          : originalDetail;
  const hookBlocked = error.code === "fault.runtime.hookBlocked";
  if (shouldSuppressChatErrorBanner(error)) {
    return null;
  }

  const handleOpenFeedback = async () => {
    openFeedbackSubmit({
      title: localizedErrorMessage.slice(0, 80),
      type: "bug",
      module: "模型调用报错",
      severity: "P2-中",
      includeLogs: true,
      description: buildErrorFeedbackDescription({
        message: localizedErrorMessage,
        detail: errorDetail,
        traceId: error.traceId,
        formatMessage: (id: string, values?: Record<string, string>) =>
          intl.formatMessage({ id }, values),
      }),
      screenshots: [],
    });
    toast(intl.formatMessage({ id: "chat.error.feedbackOpened" }));
  };

  const handleCopyError = async () => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      toast(
        intl.formatMessage({ id: "chat.error.copyFailed" }, { error: "clipboard-unavailable" }),
      );
      return;
    }

    try {
      // 错误横幅之前只能复制 TraceID，开发拿不到完整上下文。
      // 这里统一复制摘要、TraceID 和详情，方便用户一键转发完整报错信息。
      await navigator.clipboard.writeText(
        buildErrorCopyText({
          message: localizedErrorMessage,
          detail: errorDetail,
          traceId: error.traceId,
          formatMessage: (id: string, values?: Record<string, string>) =>
            intl.formatMessage({ id }, values),
        }),
      );
      toast(intl.formatMessage({ id: "chat.error.copyFull.copied" }));
    } catch (copyError) {
      toast(
        intl.formatMessage(
          { id: "chat.error.copyFailed" },
          {
            error: copyError instanceof Error ? copyError.message : String(copyError),
          },
        ),
      );
    }
  };

  return (
    <div className="flex w-full justify-center">
      <div
        data-testid={TID_CHAT_ERROR_BANNER}
        data-error-code={error.code}
        className={cn(
          "w-full flex flex-wrap items-center gap-2 rounded-xl bg-surface backdrop-blur-md border border-border px-3 py-2",
        )}
      >
        <div
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2 text-ui-base text-foreground",
            // 长拒绝说明独占一行，避免手机上的操作按钮把正文挤成逐字换行。
            wrapMessage && "basis-full",
          )}
        >
          {hookBlocked ? (
            <AnchorIcon
              aria-hidden="true"
              className="size-4 shrink-0"
              data-testid={TID_CHAT_ERROR_HOOK_ICON}
            />
          ) : (
            <InfoIcon aria-hidden="true" className="size-4 shrink-0" />
          )}
          <div
            className={cn(
              "min-w-0 font-medium",
              wrapMessage ? "whitespace-normal break-words" : "truncate",
            )}
            title={localizedErrorMessage}
          >
            {localizedErrorMessage}
          </div>
        </div>

        {checkout?.kind === "changed" ? (
          <SourceCheckoutRecoveryActions
            mismatch={checkout.mismatch}
            recovery={sourceCheckoutRecovery}
            buttonClassName={actionButtonClassName}
          />
        ) : null}

        {suggestedDefaultSpeed && onSwitchToDefaultSpeed ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="chat-error-switch-default-speed"
            onClick={() => onSwitchToDefaultSpeed(suggestedDefaultSpeed)}
            className={actionButtonClassName}
          >
            {intl.formatMessage(
              { id: "chat.error.speed.switchToDefault" },
              { speed: formatSuggestedSpeedLabel(suggestedDefaultSpeed, intl) },
            )}
          </Button>
        ) : null}

        {modelConfigMissing ||
        ((walletRejected || booleanThinkingRejected) && onOpenModelSettings) ? (
          // 配置缺失与通道拒绝都复用原模型设置入口，不另建会话配置写入路径。
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onOpenModelSettings}
            className={cn(actionButtonClassName, "gap-1.5")}
            aria-label={intl.formatMessage({ id: "chat.error.setModels" })}
          >
            <SettingsIcon className="size-3.5" />
            {intl.formatMessage({ id: "chat.error.setModels" })}
          </Button>
        ) : null}

        {!modelConfigMissing && errorDetail ? (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={actionButtonClassName}
              data-testid={TID_CHAT_ERROR_DETAILS_BUTTON}
              onClick={() => {
                // 详情之前内嵌在 banner 里展开，长错误会把消息区直接撑高，聊天滚动也会突然跳动。
                // 改成 dialog 后，横幅只保留单行摘要，详细内容放到独立浮层里看，结构和交互都更稳定。
                setDetailsDialogOpen(true);
              }}
            >
              {intl.formatMessage({ id: "chat.error.expandDetails" })}
            </Button>
            <Dialog open={detailsDialogOpen} onOpenChange={setDetailsDialogOpen}>
              <DialogContent className="max-w-2xl">
                <DialogHeader className="pr-8">
                  <DialogTitle className="whitespace-pre-wrap break-words">
                    {localizedErrorMessage}
                  </DialogTitle>
                  <DialogDescription>
                    {intl.formatMessage({ id: "chat.error.expandDetails" })}
                  </DialogDescription>
                </DialogHeader>
                <pre className="max-h-[60vh] overflow-auto rounded-xl border border-border bg-surface px-3 py-2 text-ui-base whitespace-pre-wrap text-foreground-subtle">
                  {errorDetail}
                </pre>
              </DialogContent>
            </Dialog>
          </>
        ) : null}

        {!modelConfigMissing ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void handleCopyError();
            }}
            className={cn(actionButtonClassName, "gap-1.5")}
            aria-label={intl.formatMessage({ id: "chat.error.copyFull" })}
          >
            <CopyIcon className="size-3.5" />
            {intl.formatMessage({ id: "chat.error.copyFull" })}
          </Button>
        ) : null}

        {/* 错误横幅本身就是异常态，不能再经过 Radix Tooltip 的 Popper/Slot 状态链。
            这里改成普通 Button，避免无可用模型等错误触发横幅时发生 Maximum update depth 循环。 */}
        {!modelConfigMissing ? (
          <TooltipButton
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void handleOpenFeedback();
            }}
            // ChatErrorBanner 这里之前混用了原生 button，导致按钮体系、焦点态和禁用态都绕开了设计系统。
            // 统一收口到 Button 组件后，错误横幅里的所有操作按钮才能保持同一套交互和主题表现。
            className={cn(actionButtonClassName)}
            aria-label={intl.formatMessage({ id: "chat.error.feedback" })}
            hint={error.traceId}
          >
            {intl.formatMessage({ id: "chat.error.feedback" })}
          </TooltipButton>
        ) : null}

        {!modelConfigMissing && onRetry ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRetry}
            disabled={retryDisabled}
          >
            {retryLabel ?? intl.formatMessage({ id: "chat.error.retry" })}
          </Button>
        ) : null}

        {onDismiss ? (
          <TooltipButton
            type="button"
            variant="outline"
            size="icon-sm"
            onClick={onDismiss}
            className={actionButtonClassName}
            hint={intl.formatMessage({ id: "chat.error.dismiss" })}
            aria-label={intl.formatMessage({ id: "chat.error.dismiss" })}
          >
            <X className="size-4" />
          </TooltipButton>
        ) : null}
      </div>
    </div>
  );
}
