import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
} from "react";
import { buildLCodeGitHubNewIssueUrl, LCODE_VERSION } from "@lcode/shared";
import { toast } from "@/components/ui/toast.js";
import { FeedbackErrorTip } from "./FeedbackBadges.js";
import { readFeedbackContactPreference } from "./feedbackContactPreference.js";
import {
  FeedbackScreenshotPicker,
  readScreenshotDraft,
  type ScreenshotAttachmentDraft,
} from "./FeedbackScreenshotPicker.js";
import {
  ContactSection,
  DescriptionSection,
  LogUploadToggle,
  Section,
  SubmitFooter,
} from "./FeedbackSubmitSections.js";
import { ScrollFadeViewport } from "@/components/ui/scroll-fade-viewport.js";
import { isTextInputFocused, useActiveFeedbackModelContext } from "./feedbackSubmitModelContext.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";
import type { FeedbackSubmitDraft } from "./feedbackStore.js";
import {
  cancelFeedbackCreateSubmissionJob,
  type FeedbackSubmissionJob,
  type FeedbackSubmissionProgressState,
} from "./feedbackSubmissionJob.js";
import { useFeedbackSubmissionCopy } from "./feedbackSubmissionCopy.js";
import {
  DEFAULT_FEEDBACK_MODULE,
  DEFAULT_FEEDBACK_SEVERITY,
  DEFAULT_FEEDBACK_TYPE,
  startSimplifiedFeedbackSubmission,
} from "./feedbackSubmitSubmission.js";
import type { IFeedbackService } from "@lcode/services";
import type { IPlatformService } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

const DESCRIPTION_MAX = 4000;
const CONTACT_MAX = 200;
const MAX_SCREENSHOT_ATTACHMENTS = 5;

function shouldAutoCloseFeedbackOnTicketCreated({
  includeLogs,
  screenshotCount,
}: {
  includeLogs: boolean;
  screenshotCount: number;
}): boolean {
  return includeLogs || screenshotCount > 0;
}

export function FeedbackSubmitForm({
  feedbackService,
  platform,
  initialDraft,
  initialJob,
  onSubmitted,
  onViewTickets,
  onCancel,
}: {
  feedbackService: IFeedbackService;
  platform: IPlatformService;
  initialDraft?: FeedbackSubmitDraft | null;
  initialJob: FeedbackSubmissionJob | null;
  onSubmitted: (ticketId: string) => void;
  onViewTickets: () => void;
  onCancel: () => void;
}) {
  const { intl, locale } = useLCodeIntl();
  const formatMessage = useCallback(
    (id: string, values?: Record<string, string>) => intl.formatMessage({ id }, values),
    [intl],
  );
  const appliedDraftRef = useRef<FeedbackSubmitDraft | null>(null);
  const mountedRef = useRef(true);
  const activeSubmissionJobRef = useRef(initialJob);
  const [description, setDescription] = useState("");
  const [contact, setContact] = useState(() => readFeedbackContactPreference());
  const [screenshots, setScreenshots] = useState<ScreenshotAttachmentDraft[]>([]);
  const [logsEnabled, setLogsEnabled] = useState(initialDraft?.includeLogs ?? true);
  const [submitting, setSubmitting] = useState(false);
  const [submitProgress, setSubmitProgress] = useState<FeedbackSubmissionProgressState | null>(
    null,
  );
  const [submissionJob, setSubmissionJob] = useState(initialJob);
  // 类型随草稿或原后台任务确定。首帧就隔离建议与当前会话，避免读取到问题反馈的默认日志和模型。
  const draft = submissionJob?.formDraft ?? initialDraft;
  const ticketType = draft?.type ?? DEFAULT_FEEDBACK_TYPE;
  const ticketModule = draft?.module ?? DEFAULT_FEEDBACK_MODULE;
  const ticketSeverity = draft?.severity ?? DEFAULT_FEEDBACK_SEVERITY;
  const suggestion = ticketType === "feature";
  const includeLogs = !suggestion && logsEnabled;
  const includeActiveModel = !suggestion && draft?.includeActiveModel !== false;
  const modelContext = useActiveFeedbackModelContext(includeActiveModel);
  const [error, setError] = useState<string | null>(null);
  const submissionCopy = useFeedbackSubmissionCopy(formatMessage);

  const applySubmitDraft = useCallback((draft: FeedbackSubmitDraft) => {
    appliedDraftRef.current = draft;
    setDescription(draft.description ?? draft.title ?? "");
    if (draft.contact !== undefined) {
      setContact(draft.contact);
    }
    setLogsEnabled(draft.includeLogs ?? true);
    setScreenshots(
      (draft.screenshots ?? []).map((item, index) => ({
        id: `draft-${Date.now()}-${index}`,
        filename: item.filename,
        contentType: item.contentType,
        dataBase64: item.dataBase64,
        size: item.size,
      })),
    );
    setError(null);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const activeJob = activeSubmissionJobRef.current;
      const activeState = activeJob?.getState();
      if (activeJob && activeState?.status === "running" && !activeState.ticketId) {
        void cancelFeedbackCreateSubmissionJob(activeJob);
      }
    };
  }, []);

  useEffect(() => {
    if (!submissionJob) return;
    const subscription = submissionJob.subscribe((jobState) => {
      setSubmitProgress(jobState.progress);
      setSubmitting(jobState.status === "running" || jobState.status === "paused-log");
      if (jobState.status === "error") {
        setError(jobState.error ?? formatMessage("feedback.submission.failedLabel"));
      }
    });
    return () => subscription.dispose();
  }, [formatMessage, submissionJob]);

  useEffect(() => {
    if (!initialDraft || appliedDraftRef.current === initialDraft) return;
    applySubmitDraft(initialDraft);
  }, [applySubmitDraft, initialDraft]);

  const appendScreenshotFiles = useCallback(
    async (files: File[]) => {
      const imageFiles = files.filter((file) => file.type.startsWith("image/"));
      if (imageFiles.length === 0) return;

      setError(null);
      try {
        const remaining = Math.max(MAX_SCREENSHOT_ATTACHMENTS - screenshots.length, 0);
        const next = await Promise.all(
          imageFiles.slice(0, remaining).map((file) => readScreenshotDraft(file)),
        );
        if (next.length > 0) {
          setScreenshots((current) => [...current, ...next].slice(0, MAX_SCREENSHOT_ATTACHMENTS));
        }
        if (imageFiles.length > remaining) {
          setError(
            formatMessage("feedback.submit.screenshotLimit", {
              count: String(MAX_SCREENSHOT_ATTACHMENTS),
            }),
          );
        }
      } catch (readError) {
        setError(getErrorMessage(readError));
      }
    },
    [formatMessage, screenshots.length],
  );

  const handleFormPaste = useCallback(
    (event: ReactClipboardEvent<HTMLDivElement>) => {
      if (isTextInputFocused(event.currentTarget.ownerDocument)) return;

      const files = Array.from(event.clipboardData.files).filter((file) =>
        file.type.startsWith("image/"),
      );
      if (files.length === 0) return;

      event.preventDefault();
      void appendScreenshotFiles(files);
    },
    [appendScreenshotFiles],
  );

  const handleCancel = useCallback(() => {
    const activeJob = activeSubmissionJobRef.current;
    const activeState = activeJob?.getState();
    if (submitting && activeJob && activeState?.status === "running" && !activeState.ticketId) {
      void cancelFeedbackCreateSubmissionJob(activeJob, { onCancelError: setError });
      return;
    }
    onCancel();
  }, [onCancel, submitting]);

  const handleSubmit = useCallback(async () => {
    const trimmedDescription = description.trim();
    if (!trimmedDescription) {
      setError(
        formatMessage(
          suggestion
            ? "feedback.submit.feature.missingDescription"
            : "feedback.submit.missingDescription",
        ),
      );
      return;
    }
    setSubmitting(true);
    setSubmitProgress({
      kind: "working",
      label: formatMessage("feedback.submission.connectingLabel"),
      detail: formatMessage("feedback.submission.connectingDetail"),
      indeterminate: true,
    });
    setError(null);
    try {
      const shouldCloseOnTicketCreated = shouldAutoCloseFeedbackOnTicketCreated({
        includeLogs,
        screenshotCount: screenshots.length,
      });
      const job = await startSimplifiedFeedbackSubmission({
        feedbackService,
        // 后端正文使用 trim 后的内容，但后台卡片恢复时必须保留用户输入原文。
        description,
        contact,
        screenshots,
        includeLogs,
        ticketType,
        ticketSeverity,
        ticketModule,
        includeActiveModel,
        modelContext,
        locale,
        copy: submissionCopy,
        formatMessage: intl.formatMessage,
        onTicketCreated: shouldCloseOnTicketCreated
          ? () => {
              if (mountedRef.current) {
                onCancel();
              }
            }
          : undefined,
        onCompleted: (ticketId, logDetail) => {
          // 附件由后台任务上传，表单此时可能已关闭，仍需告知用户实际附带的日志数量。
          const message = logDetail
            ? formatMessage("feedback.submission.logToast", { detail: logDetail })
            : formatMessage(
                suggestion ? "feedback.suggestion.submitted" : "feedback.submission.submittedToast",
              );
          toast(message, { durationMs: 3000 });
          if (!mountedRef.current) return;
          window.setTimeout(() => {
            if (mountedRef.current && activeSubmissionJobRef.current?.id === job.id) {
              onSubmitted(ticketId);
            }
          }, 1200);
        },
        onError: (message) => {
          if (mountedRef.current) setError(message);
        },
      });
      activeSubmissionJobRef.current = job;
      if (mountedRef.current) {
        setSubmissionJob(job);
      }
      void job.done
        .catch(() => undefined)
        .finally(() => {
          if (mountedRef.current && activeSubmissionJobRef.current?.id === job.id) {
            setSubmitting(false);
          }
        });
    } catch (submitError) {
      setError(getErrorMessage(submitError));
      setSubmitting(false);
    }
  }, [
    contact,
    description,
    feedbackService,
    formatMessage,
    includeActiveModel,
    includeLogs,
    locale,
    modelContext,
    onCancel,
    onSubmitted,
    screenshots,
    submissionCopy,
    suggestion,
    ticketModule,
    ticketSeverity,
    ticketType,
  ]);

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-popover text-foreground"
      onPaste={handleFormPaste}
    >
      <ScrollFadeViewport className="px-6 pb-4 pt-3">
        <div className="mx-auto flex max-w-[720px] flex-col gap-3">
          <DescriptionSection
            suggestion={suggestion}
            value={description}
            max={DESCRIPTION_MAX}
            onChange={setDescription}
            formatMessage={formatMessage}
          />
          <Section
            title={formatMessage("feedback.submit.simple.screenshotTitle")}
            right={
              <span className="text-ui-xs tabular-nums text-foreground-subtle">
                {screenshots.length}/{MAX_SCREENSHOT_ATTACHMENTS}
              </span>
            }
          >
            <FeedbackScreenshotPicker
              screenshots={screenshots}
              screenshotHint={formatMessage(
                suggestion
                  ? "feedback.submit.feature.screenshotHint"
                  : "feedback.submit.simple.screenshotHint",
              )}
              screenshotPrivacyHint={formatMessage("feedback.submit.simple.screenshotPrivacyHint")}
              addScreenshotLabel={formatMessage("feedback.submit.addScreenshot")}
              removeScreenshotLabel={formatMessage("feedback.submit.removeScreenshot")}
              onChange={setScreenshots}
              onAddFiles={(files) => {
                void appendScreenshotFiles(files);
              }}
            />
          </Section>
          <ContactSection
            suggestion={suggestion}
            value={contact}
            max={CONTACT_MAX}
            onChange={setContact}
            formatMessage={formatMessage}
          />
          {!suggestion && (
            <LogUploadToggle
              checked={includeLogs}
              onCheckedChange={setLogsEnabled}
              label={formatMessage("feedback.submit.simple.logsLabel")}
              hint={formatMessage("feedback.submit.simple.logsHint")}
            />
          )}
          {error ? <FeedbackErrorTip message={error} /> : null}
        </div>
      </ScrollFadeViewport>
      <SubmitFooter
        suggestion={suggestion}
        submitting={submitting}
        submitProgress={submitProgress}
        submitDisabled={submitting || submitProgress?.kind === "success" || !description.trim()}
        onViewTickets={onViewTickets}
        onOpenGitHubIssues={() =>
          platform.openExternal(
            buildLCodeGitHubNewIssueUrl({
              description,
              type: ticketType,
              module: ticketModule,
              severity: ticketSeverity,
              modelDisplay: modelContext.display || modelContext.model,
              appVersion: LCODE_VERSION,
            }),
          )
        }
        onCancel={handleCancel}
        onSubmit={handleSubmit}
        formatMessage={formatMessage}
      />
    </div>
  );
}
