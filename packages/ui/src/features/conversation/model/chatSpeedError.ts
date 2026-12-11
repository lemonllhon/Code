import type { IntlInstance } from "@/shared/i18n/IntlProvider.js";
import type { LCodeUiError } from "@/shared/lib/lcodeUiError.js";
import { modelSpeedLabelId } from "@/features/composer/toolbar/modelSpeedOptions.js";

export function resolveSuggestedDefaultSpeed(error: LCodeUiError): string | undefined {
  return error.attribution?.speedFailure?.suggestedSpeed;
}

export function formatSuggestedSpeedLabel(speed: string, intl: IntlInstance): string {
  const labelId = modelSpeedLabelId(speed);
  return labelId ? intl.formatMessage({ id: labelId }) : speed;
}

export function formatSpeedFailureErrorMessage(
  error: LCodeUiError,
  intl: IntlInstance,
): string | undefined {
  const speedFailure = error.attribution?.speedFailure;
  if (!speedFailure) return undefined;
  const speed = formatSuggestedSpeedLabel(speedFailure.suggestedSpeed, intl);
  const id =
    speedFailure.cause === "rejected"
      ? "chat.error.speed.rejected"
      : "chat.error.speed.interrupted";
  return intl.formatMessage({ id }, { speed });
}

export function speedFailureErrorDetail(
  error: LCodeUiError,
  originalDetail?: string,
): string | undefined {
  const speedFailure = error.attribution?.speedFailure;
  if (!speedFailure) return originalDetail;
  const facts = [
    `speedFailure.cause=${speedFailure.cause}`,
    `speedFailure.requestedSpeed=${speedFailure.requestedSpeed}`,
    `speedFailure.suggestedSpeed=${speedFailure.suggestedSpeed}`,
  ].join("\n");
  return [...new Set([error.message, error.underlyingErrorMessage, originalDetail, facts])]
    .filter(Boolean)
    .join("\n\n");
}
