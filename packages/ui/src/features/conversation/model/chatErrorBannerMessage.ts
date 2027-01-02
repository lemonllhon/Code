import {
  MEDIA_BUDGET_CURRENT_ATTACHMENT_TOO_LARGE_ERROR_CODE,
  MEDIA_BUDGET_CURRENT_IMAGE_TOO_LARGE_ERROR_CODE,
  MEDIA_BUDGET_CURRENT_VIDEO_TOO_LARGE_ERROR_CODE,
  resolveWorktreeBindingHealthKind,
} from "@lcode/shared";
import type { IntlInstance } from "@/shared/i18n/IntlProvider.js";
import type { LCodeUiError } from "@/shared/lib/lcodeUiError.js";
import {
  getProviderBusinessErrorMessageId,
  isSuspiciousEmptyModelResultMessage,
  resolveProviderBusinessErrorCode,
} from "@/features/settings/providers/model/providerBusinessError.js";
import { resolveSourceCheckoutError } from "@/features/git/branch-switcher/sourceCheckoutError.js";
import { formatRoutingErrorMessage } from "./chatRoutingError.js";
import { thoughtLevelLabelId } from "@/features/composer/toolbar/thoughtLevelLabels.js";
import { formatSpeedFailureErrorMessage } from "./chatSpeedError.js";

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
  "LCODE_RUNTIME_MODEL_UNAVAILABLE",
  "LCODE_BIGMODEL_TEAM_PLAN_MEMBER_REQUIRED",
]);

const MODEL_CONFIG_MISSING_CODES = new Set([
  "model_config_missing",
  "MODEL_CONFIG_MISSING",
  "ModelConfigMissing",
]);

export function isModelConfigMissingError(error: Pick<LCodeUiError, "code" | "message">): boolean {
  return Boolean(error.code && MODEL_CONFIG_MISSING_CODES.has(error.code));
}

export function isBlankStopResponse(error: Pick<LCodeUiError, "attribution">): boolean {
  return (
    error.attribution?.reason === "empty_model_response" &&
    error.attribution.providerErrorCode === "blank_stop_response"
  );
}

const COMPACT_RAPID_REFILL_MESSAGE_PREFIX = "Autocompact stopped because the context refilled";

export function isCompactRapidRefillBreakerError(error: LCodeUiError): boolean {
  return (
    error.attribution?.reason === "compact_rapid_refill_breaker" ||
    error.message.startsWith(COMPACT_RAPID_REFILL_MESSAGE_PREFIX)
  );
}

export function isBooleanThinkingRequestError(error: LCodeUiError): boolean {
  const { attribution } = error;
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
  checkout = resolveSourceCheckoutError(error),
): string {
  const bindingHealth = resolveWorktreeBindingHealthKind(error.code);
  if (bindingHealth) {
    return intl.formatMessage({ id: `chat.error.worktreeBinding.${bindingHealth}` });
  }
  if (isModelConfigMissingError(error)) {
    return intl.formatMessage({ id: "chat.error.noAvailableModel" });
  }
  if (checkout?.kind === "missing") {
    return intl.formatMessage({ id: "chat.error.sourceCheckoutMissing" });
  }
  if (checkout?.kind === "unavailable") {
    return intl.formatMessage({ id: "chat.error.sourceCheckoutUnavailable" });
  }
  if (checkout?.kind === "changed") {
    const { expected, current } = checkout.mismatch;
    return intl.formatMessage({ id: "chat.error.sourceCheckoutChanged" }, { expected, current });
  }
  const routingMessage = formatRoutingErrorMessage(error, intl);
  if (routingMessage) return routingMessage;

  const reasoningFailure = error.attribution?.reasoningFailure;
  if (reasoningFailure) {
    const label = thoughtLevelLabelId(reasoningFailure.requestedLevel);
    return intl.formatMessage(
      { id: "chat.error.reasoning.rejected" },
      {
        model:
          error.attribution?.modelId ??
          intl.formatMessage({ id: "chat.error.reasoning.currentModel" }),
        level: label ? intl.formatMessage({ id: label }) : reasoningFailure.requestedLevel,
      },
    );
  }
  const speedFailureMessage = formatSpeedFailureErrorMessage(error, intl);
  if (speedFailureMessage) return speedFailureMessage;

  if (isCompactRapidRefillBreakerError(error)) {
    return intl.formatMessage({ id: "chat.error.compactRapidRefillBreaker" });
  }

  if (isBooleanThinkingRequestError(error)) {
    return intl.formatMessage({ id: "chat.error.booleanThinkingRequired" });
  }

  // 只有 Core 确认续写耗尽才提示核对已执行的操作，普通空响应不能据此推断已续写。
  if (isBlankStopResponse(error)) {
    return intl.formatMessage({ id: "chat.error.blankStopResponse" });
  }
  if (error.attribution?.providerErrorCode === "reasoning_only_response") {
    return intl.formatMessage({ id: "lcode.error.reasoningOnlyResponse" });
  }

  const providerBusinessCode = resolveProviderBusinessErrorCode(error);
  // 该轮可能已执行工具，不能把空回复解释成登录过期或建议直接重发原任务。
  if (
    error.attribution?.providerErrorCode === "OAUTH_AGY_EMPTY_RESPONSE" ||
    providerBusinessCode === "OAUTH_AGY_EMPTY_RESPONSE"
  ) {
    return intl.formatMessage({ id: "lcode.error.agyEmptyResponse" });
  }
  const providerBusinessMessageId = getProviderBusinessErrorMessageId(providerBusinessCode);
  if (providerBusinessMessageId) {
    return intl.formatMessage({ id: providerBusinessMessageId });
  }

  if (isSuspiciousEmptyModelResultMessage(error.message)) {
    return intl.formatMessage({ id: "lcode.error.modelSuspiciousEmpty" });
  }

  return error.code && LOCALIZED_ERROR_CODES.has(error.code)
    ? intl.formatMessage({ id: `lcode.error.${error.code}` })
    : error.message;
}

export function shouldSuppressChatErrorBanner(
  error: Pick<LCodeUiError, "code" | "message">,
): boolean {
  return Boolean(
    error.code === "LCODE_RUNTIME_MODEL_UNAVAILABLE" &&
    HISTORICAL_MODEL_UNAVAILABLE_MESSAGES.some((message) => error.message.includes(message)),
  );
}
