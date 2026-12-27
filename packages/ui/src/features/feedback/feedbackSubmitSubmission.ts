import {
  DEFAULT_FEEDBACK_TICKET_FRAMEWORK,
  type FeedbackTicketModule,
  type FeedbackTicketSeverity,
  type FeedbackTicketType,
} from "@lcode/shared";
import type { IFeedbackService } from "@lcode/services";
import { persistFeedbackContactPreference } from "./feedbackContactPreference.js";
import type { FeedbackSubmitDraft } from "./feedbackStore.js";
import type { ScreenshotAttachmentDraft } from "./FeedbackScreenshotPicker.js";
import {
  buildDeveloperFacingDescription,
  buildFeedbackTitle,
} from "./feedbackSubmitDescription.js";
import type { FeedbackAgentModelContext } from "./feedbackSubmitModelContext.js";
import type { FeedbackSubmissionCopy } from "./feedbackSubmissionCopy.js";
import { startFeedbackSubmissionJob, type FeedbackSubmissionJob } from "./feedbackSubmissionJob.js";

const FEEDBACK_LCODE_AGENT_LABEL = "LCode Agent";

export const DEFAULT_FEEDBACK_TYPE: FeedbackTicketType = "bug";
export const DEFAULT_FEEDBACK_SEVERITY: FeedbackTicketSeverity = "P2-中";
export const DEFAULT_FEEDBACK_MODULE: FeedbackTicketModule = "其它";

export async function startSimplifiedFeedbackSubmission({
  feedbackService,
  title,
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
  copy,
  formatMessage,
  onTicketCreated,
  onCompleted,
  onError,
}: {
  feedbackService: IFeedbackService;
  title?: string;
  description: string;
  contact: string;
  screenshots: ScreenshotAttachmentDraft[];
  includeLogs: boolean;
  ticketType: FeedbackTicketType;
  ticketSeverity: FeedbackTicketSeverity;
  ticketModule: FeedbackTicketModule;
  includeActiveModel?: boolean;
  modelContext: FeedbackAgentModelContext;
  locale: "zh-CN" | "en-US";
  copy: FeedbackSubmissionCopy;
  formatMessage: (descriptor: { id: string }, values?: Record<string, string>) => string;
  onTicketCreated?: (ticketId: string) => void;
  onCompleted: (ticketId: string, logDetail?: string) => void;
  onError: (message: string) => void;
}): Promise<FeedbackSubmissionJob> {
  const device = await feedbackService.getDeviceSnapshot();
  const framework = DEFAULT_FEEDBACK_TICKET_FRAMEWORK;
  const normalizedDescription = description.trim();
  const trimmedContact = contact.trim();
  // 产品建议与当前任务无关。只提交建议正文和版本、平台，不把问题诊断模板或会话字段写入公开工单。
  const context =
    ticketType === "feature"
      ? {
          description: normalizedDescription,
          device: {
            appVersion: device.appVersion,
            osPlatform: device.osPlatform,
            osArch: device.osArch,
          },
        }
      : {
          description: buildDeveloperFacingDescription({
            raw: normalizedDescription,
            modelContext,
            ticketType,
            ticketModule,
            ticketSeverity,
            formatMessage,
          }),
          severity: ticketSeverity,
          module: ticketModule,
          framework,
          device: {
            ...device,
            agentProvider: FEEDBACK_LCODE_AGENT_LABEL,
            agentFramework: framework,
            ...(modelContext.model ? { agentModel: modelContext.model } : {}),
            ...(modelContext.display ? { agentModelDisplay: modelContext.display } : {}),
          },
        };
  persistFeedbackContactPreference(trimmedContact);
  const attachmentDrafts = screenshots.map(({ id: _id, ...screenshot }) => ({ ...screenshot }));
  const formDraft: FeedbackSubmitDraft = {
    ...(title !== undefined ? { title } : {}),
    description,
    contact,
    screenshots: attachmentDrafts,
    includeLogs,
    includeActiveModel,
    type: ticketType,
    severity: ticketSeverity,
    module: ticketModule,
  };
  return startFeedbackSubmissionJob({
    feedbackService,
    ticketInput: {
      title: buildFeedbackTitle(title ?? normalizedDescription, formatMessage),
      type: ticketType,
      ...context,
      source: "desktop-app",
      contact: trimmedContact || undefined,
      locale,
    },
    screenshots: attachmentDrafts,
    includeLogs,
    formDraft,
    copy,
    onTicketCreated,
    onCompleted,
    onError,
  });
}
