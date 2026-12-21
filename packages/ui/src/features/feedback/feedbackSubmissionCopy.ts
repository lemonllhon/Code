import { useMemo } from "react";
import zhCN from "@/shared/i18n/locales/zh-CN.js";

type FormatMessage = (id: string, values?: Record<string, string>) => string;
export type FeedbackSubmissionCopy = ReturnType<typeof createFeedbackSubmissionCopy>;

function createFeedbackSubmissionCopy(formatMessage: FormatMessage) {
  return {
    connectingLabel: formatMessage("feedback.submission.connectingLabel"),
    connectingDetail: formatMessage("feedback.submission.connectingDetail"),
    cancelingCreateLabel: formatMessage("feedback.submission.cancelingCreateLabel"),
    cancelingCreateDetail: formatMessage("feedback.submission.cancelingCreateDetail"),
    canceledLabel: formatMessage("feedback.submission.canceledLabel"),
    canceledDetail: formatMessage("feedback.submission.canceledDetail"),
    uploadingScreenshotLabel: formatMessage("feedback.submission.uploadingScreenshotLabel"),
    submittedLabel: formatMessage("feedback.submission.submittedLabel"),
    submittedDetail: formatMessage("feedback.submission.submittedDetail"),
    noLogsDetail: formatMessage("feedback.submission.noLogsDetail"),
    uploadedLogsDetail: (included: number, truncated?: number) => {
      const count = String(included);
      if (truncated === undefined) return formatMessage("feedback.submission.logCount", { count });
      if (truncated === 0) return formatMessage("feedback.submission.logsUncut", { count });
      return formatMessage("feedback.submission.logCounts", {
        count,
        truncated: String(truncated),
      });
    },
    failedLabel: formatMessage("feedback.submission.failedLabel"),
    networkErrorDetail: formatMessage("feedback.submission.networkErrorDetail"),
    postCreateNetworkErrorDetail: formatMessage("feedback.submission.postCreateNetworkErrorDetail"),
    pausingLogLabel: formatMessage("feedback.submission.pausingLogLabel"),
    pausingLogDetail: formatMessage("feedback.submission.pausingLogDetail"),
    exportingLogLabel: formatMessage("feedback.submission.exportingLogLabel"),
    exportingLogDetail: formatMessage("feedback.submission.exportingLogDetail"),
    uploadingLogLabel: formatMessage("feedback.submission.uploadingLogLabel"),
    logUploadSuccessLabel: formatMessage("feedback.submission.logUploadSuccessLabel"),
    logUploadPausedLabel: formatMessage("feedback.submission.logUploadPausedLabel"),
    logUploadPausedDetail: formatMessage("feedback.submission.logUploadPausedDetail"),
    preparingUploadDetail: formatMessage("feedback.submission.preparingUploadDetail"),
  };
}

// 独立后台任务保留原有中文默认值，与表单共用同一份词条。
export const DEFAULT_SUBMISSION_COPY = createFeedbackSubmissionCopy((id, values) => {
  let message = zhCN[id] ?? id;
  for (const [key, value] of Object.entries(values ?? {})) {
    message = message.replaceAll(`{${key}}`, value);
  }
  return message;
});

export function useFeedbackSubmissionCopy(formatMessage: FormatMessage): FeedbackSubmissionCopy {
  return useMemo(() => createFeedbackSubmissionCopy(formatMessage), [formatMessage]);
}
