/**
 * ChatErrorBanner — 错误提示组件
 *
 * 显示 LCode Agent 链路中的错误，带 traceId 方便排查。
 */
import { useState } from "react";
import {
  MEDIA_BUDGET_CURRENT_ATTACHMENT_TOO_LARGE_ERROR_CODE,
  MEDIA_BUDGET_CURRENT_IMAGE_TOO_LARGE_ERROR_CODE,
  MEDIA_BUDGET_CURRENT_VIDEO_TOO_LARGE_ERROR_CODE,
  TID_CHAT_ERROR_DETAILS_BUTTON,
  TID_CHAT_ERROR_BANNER,
  TID_CHAT_ERROR_HOOK_ICON,
} from "@lcode/shared";
import { AnchorIcon, CopyIcon, InfoIcon, SettingsIcon, X } from "lucide-react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { IntlInstance } from "@/shared/i18n/IntlProvider.js";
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
import {
  getProviderBusinessErrorMessageId,
  resolveProviderBusinessErrorCode,
} from "@/features/settings/providers/model/providerBusinessError.js";
import {
  buildErrorCopyText,
  buildErrorFeedbackDescription,
} from "@/features/feedback/model/errorFeedbackDraft.js";
import { isSuspiciousEmptyModelResultMessage } from "@/features/settings/providers/model/providerBusinessError.js";
import { parseSourceCheckoutChangedError } from "@/features/git/branch-switcher/sourceCheckoutError.js";
import {
  SourceCheckoutRecoveryActions,
  type SourceCheckoutRecoveryHandlers,
} from "@/features/git/branch-switcher/SourceCheckoutRecoveryActions.js";
import type { LCodeUiError } from "@/shared/lib/lcodeUiError.js";
import {
  formatRoutingErrorMessage,
  routingErrorDetail,
} from "@/features/conversation/model/chatRoutingError.js";

const HISTORICAL_MODEL_UNAVAILABLE_MESSAGES = [
  "历史任务使用的模型已不可用",
  "The model used by this historical task is no longer available",
];

const LOCALIZED_ERROR_CODES = new Set([
  "TASK_OWNED_BY_OTHER_HOST",
  "STALE_TASK_OWNER_COMMAND",
  "NO_ACTIVE_TASK_OWNER",
  "OWNER_COMMAND_FAILED",
  MEDIA_BUDGET_CURRENT_ATTACHMENT_TOO_LARGE_ERROR_CODE,
  MEDIA_BUDGET_CURRENT_IMAGE_TOO_LARGE_ERROR_CODE,
  MEDIA_BUDGET_CURRENT_VIDEO_TOO_LARGE_ERROR_CODE,
  // 服务层错误 message 是跨进程兜底，不能作为最终 UI 语言来源。
  // 历史任务模型不可用要按稳定 code 本地化，避免英文界面显示中文提示。
  "LCODE_RUNTIME_MODEL_UNAVAILABLE",
  "LCODE_BIGMODEL_TEAM_PLAN_MEMBER_REQUIRED",
]);

const MODEL_CONFIG_MISSING_CODES = new Set([
  "model_config_missing",
  "MODEL_CONFIG_MISSING",
  "ModelConfigMissing",
]);

function isModelConfigMissingError(error: Pick<LCodeUiError, "code" | "message">): boolean {
  // 桌面端发送前 registry 为空时，agent 会退回 CLI config 并抛 Model config is missing。
  // 真实原因是“当前没有可用模型”，不能把 CLI 配置路径直接暴露给桌面用户。
  // 这里只按结构化 code 识别，避免 UNKNOWN/SEND_FAILED 等包装错误的可读 message
  // 碰巧包含同一段文本时被误判，并连带隐藏复制、反馈等诊断入口。
  return Boolean(error.code && MODEL_CONFIG_MISSING_CODES.has(error.code));
}

function isBooleanThinkingRequestError(error: LCodeUiError): boolean {
  const { attribution } = error;
  // 同一个模型 ID 可以经过不同协议，只有明确的 Chat Completions 参数拒绝才提示这个映射。
  return (
    attribution?.statusCode === 400 &&
    attribution.reason === "invalid_request" &&
    attribution.providerKind === "openai-compatible" &&
    [error.message, error.underlyingErrorMessage].some((message) =>
      /^thinking must be boolean\.?$/iu.test(message?.trim() ?? ""),
    )
  );
}

export function resolveChatErrorBannerDisplayMessage(
  error: LCodeUiError,
  intl: IntlInstance,
): string {
  if (isModelConfigMissingError(error)) {
    return intl.formatMessage({ id: "chat.error.noAvailableModel" });
  }
  const routingMessage = formatRoutingErrorMessage(error, intl);
  if (routingMessage) return routingMessage;

  if (isBooleanThinkingRequestError(error)) {
    return intl.formatMessage({ id: "chat.error.booleanThinkingRequired" });
  }

  const providerBusinessCode = resolveProviderBusinessErrorCode(error);
  const providerBusinessMessageId = getProviderBusinessErrorMessageId(providerBusinessCode);
  if (providerBusinessMessageId) {
    return intl.formatMessage({ id: providerBusinessMessageId });
  }

  if (isSuspiciousEmptyModelResultMessage(error.message)) {
    return intl.formatMessage({ id: "lcode.error.modelSuspiciousEmpty" });
  }

  const checkoutMismatch =
    parseSourceCheckoutChangedError(error.message) ??
    parseSourceCheckoutChangedError(error.underlyingErrorMessage);
  if (checkoutMismatch) {
    return intl.formatMessage(
      { id: "chat.error.sourceCheckoutChanged" },
      { expected: checkoutMismatch.expected, current: checkoutMismatch.current },
    );
  }

  return error.code && LOCALIZED_ERROR_CODES.has(error.code)
    ? intl.formatMessage({ id: `lcode.error.${error.code}` })
    : error.message;
}

export function shouldSuppressChatErrorBanner(
  error: Pick<LCodeUiError, "code" | "message">,
): boolean {
  // 只有历史恢复残留的模型不可用提示才隐藏；当前发送/草稿报错需要展示，
  // 否则 registry 移除模型后用户会看到“请求没返回”而没有任何可操作反馈。
  return Boolean(
    error.code === "LCODE_RUNTIME_MODEL_UNAVAILABLE" &&
    HISTORICAL_MODEL_UNAVAILABLE_MESSAGES.some((message) => error.message.includes(message)),
  );
}

export function ChatErrorBanner({
  error,
  onRetry,
  retryLabel,
  retryDisabled,
  onDismiss,
  onOpenModelSettings,
  sourceCheckoutRecovery,
}: {
  error: LCodeUiError;
  onRetry?: () => void;
  retryLabel?: string;
  retryDisabled?: boolean;
  onDismiss?: () => void;
  onOpenModelSettings?: () => void;
  sourceCheckoutRecovery?: SourceCheckoutRecoveryHandlers;
}) {
  const { intl } = useLCodeIntl();
  const openFeedbackSubmit = useFeedbackStore((state) => state.openSubmit);
  const [detailsDialogOpen, setDetailsDialogOpen] = useState(false);
  const actionButtonClassName = "shrink-0";
  const iconButtonClassName = "shrink-0";
  const modelConfigMissing = isModelConfigMissingError(error);
  const booleanThinkingRejected = isBooleanThinkingRequestError(error);
  const walletRejected = resolveProviderBusinessErrorCode(error) === "wallet_request_not_supported";
  const checkoutMismatch =
    parseSourceCheckoutChangedError(error.message) ??
    parseSourceCheckoutChangedError(error.underlyingErrorMessage);
  // 路由归因只是补充事实；不能覆盖明确的配置缺失错误，须与显示消息解析入口保持同一优先级。
  const routingMessage = modelConfigMissing ? undefined : formatRoutingErrorMessage(error, intl);
  const wrapMessage = Boolean(
    routingMessage || walletRejected || booleanThinkingRejected || checkoutMismatch,
  );
  const localizedErrorMessage = routingMessage ?? resolveChatErrorBannerDisplayMessage(error, intl);
  const originalDetail = routingErrorDetail(error);
  // 本地化后仍需保留现场固定标识和原响应，否则复制提示无法继续关联供应商诊断。
  const errorDetail = walletRejected
    ? [error.message, "provider_code=wallet_request_not_supported", originalDetail]
        .filter(Boolean)
        .join("\n\n")
    : booleanThinkingRejected
      ? [...new Set([error.message, error.underlyingErrorMessage, originalDetail])]
          .filter(Boolean)
          .join("\n\n")
      : checkoutMismatch
        ? [...new Set([error.message, originalDetail])].filter(Boolean).join("\n\n")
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
      includeLogs: false,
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

        {checkoutMismatch ? (
          <SourceCheckoutRecoveryActions
            mismatch={checkoutMismatch}
            recovery={sourceCheckoutRecovery}
            buttonClassName={actionButtonClassName}
          />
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
                <DialogHeader>
                  <DialogTitle className="whitespace-pre-wrap">{localizedErrorMessage}</DialogTitle>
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
          <Button variant="outline" size="sm" onClick={onRetry} disabled={retryDisabled}>
            {retryLabel ?? intl.formatMessage({ id: "chat.error.retry" })}
          </Button>
        ) : null}

        {onDismiss ? (
          <TooltipButton
            type="button"
            variant="outline"
            size="icon-sm"
            onClick={onDismiss}
            className={cn(iconButtonClassName)}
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
