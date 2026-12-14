import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

type FormatMessage = ReturnType<typeof useLCodeIntl>["intl"]["formatMessage"];
type SimpleFormatMessage = (descriptor: { id: string }) => string;

export function formatBackgroundTaskElapsedLabel(elapsedMs: number, formatMessage: FormatMessage) {
  const totalSeconds = Math.max(1, Math.floor(elapsedMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  if (minutes > 0) {
    return formatMessage(
      { id: "chat.longRunning.elapsedMinutesSeconds" },
      { minutes: String(minutes), seconds: String(seconds) },
    );
  }

  return formatMessage(
    { id: "chat.longRunning.elapsedSeconds" },
    { seconds: String(totalSeconds) },
  );
}

/** 状态面板运行行用的纯时长简写（去“已运行/Running for”前缀，最多保留两段）。 */
export function formatCompactElapsedDuration(
  elapsedMs: number,
  formatMessage: SimpleFormatMessage,
  locale?: string,
): string {
  const totalSeconds = Math.max(1, Math.floor(elapsedMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const restSeconds = totalSeconds % 60;
  const hourUnit = formatMessage({ id: "chat.summaryPanel.duration.hours" });
  const minuteUnit = formatMessage({ id: "chat.summaryPanel.duration.minutes" });
  const secondUnit = formatMessage({ id: "chat.summaryPanel.duration.seconds" });
  const parts: string[] = [];

  if (hours > 0) parts.push(`${hours}${hourUnit}`);
  if (minutes > 0) parts.push(`${minutes}${minuteUnit}`);
  if (restSeconds > 0 || parts.length === 0) parts.push(`${restSeconds}${secondUnit}`);

  // 中文单位紧贴数字且段间免空格（如 1分25秒）；英文缩写段间保留空格（如 1m 25s）。
  const separator = locale === "zh-CN" ? "" : " ";
  return parts.slice(0, 2).join(separator);
}
