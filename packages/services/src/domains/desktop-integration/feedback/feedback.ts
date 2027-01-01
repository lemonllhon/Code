import type {
  CreateFeedbackTicketInput,
  FeedbackAttachment,
  FeedbackAttachmentKind,
  FeedbackComment,
  FeedbackListQuery,
  FeedbackListResult,
  FeedbackLogArchive,
  FeedbackTicketDetail,
  FeedbackUnreadSummary,
} from "@lcode/shared";
import { ServiceChannels } from "@lcode/shared";
import type { Event } from "@lcode/rpc";
import { createServiceDescriptor } from "#src/di/descriptors.js";

export interface FeedbackUploadProgress {
  id: string;
  phase: "preparing" | "uploading" | "complete" | "canceled";
  uploadedBytes: number;
  totalBytes: number;
}

interface FeedbackCreateOptions {
  operationId?: string;
}

export interface FeedbackSyncUpdatesOptions {
  force?: boolean;
}

export interface IFeedbackService {
  create(
    input: CreateFeedbackTicketInput,
    options?: FeedbackCreateOptions,
  ): Promise<FeedbackTicketDetail>;
  cancelCreate(operationId: string): Promise<void>;
  list(query?: FeedbackListQuery): Promise<FeedbackListResult>;
  getUnreadSummary(): Promise<FeedbackUnreadSummary>;
  syncUpdates(options?: FeedbackSyncUpdatesOptions): Promise<FeedbackUnreadSummary>;
  markRead(ticketIds?: string[]): Promise<FeedbackUnreadSummary>;
  onDidChangeUnread: Event<FeedbackUnreadSummary>;
  deleteLocal(id: string): Promise<void>;
  get(id: string): Promise<FeedbackTicketDetail>;
  comment(id: string, body: string): Promise<FeedbackComment>;
  uploadAttachmentWithProgress(
    id: string,
    kind: FeedbackAttachmentKind,
    file: { path: string; filename?: string; contentType?: string; messageId?: string },
    progressId: string,
  ): Promise<FeedbackAttachment>;
  cancelUpload(progressId: string): Promise<void>;
  onDynamicUploadProgress(id: string): Event<FeedbackUploadProgress>;
  uploadAttachmentData(
    id: string,
    kind: FeedbackAttachmentKind,
    file: {
      dataBase64: string;
      filename: string;
      contentType: string;
      messageId?: string;
    },
  ): Promise<FeedbackAttachment>;
  getDeviceSnapshot(): Promise<import("@lcode/shared").FeedbackDeviceInfo>;
  prepareCompactLogArchive(options?: {
    full?: boolean;
    progressId?: string;
  }): Promise<FeedbackLogArchive>;
  cleanupPreparedLogArchive(path: string): Promise<void>;
}

export const IFeedbackService = createServiceDescriptor<IFeedbackService>(ServiceChannels.Feedback);
