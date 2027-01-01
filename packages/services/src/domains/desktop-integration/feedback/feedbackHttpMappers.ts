import type {
  CreateFeedbackTicketInput,
  FeedbackAttachment,
  FeedbackAttachmentKind,
  FeedbackComment,
  FeedbackCommentAttachment,
  FeedbackDeviceInfo,
  FeedbackTicketDetail,
  FeedbackTicketEvent,
  FeedbackTicketFramework,
  FeedbackTicketLatestReply,
  FeedbackTicketSeverity,
  FeedbackTicketStatus,
  FeedbackTicketSummary,
  FeedbackTicketType,
} from "@lcode/shared";
import {
  environmentToDeviceInfo,
  normalizeFeedbackTime,
  readString,
  toStableNumericId,
} from "./feedbackHttpNormalizers.js";

export { readString, toStableNumericId };

export interface FeedbackLatestReplyResponse {
  message_id?: string | number | null;
  author?: string | null;
  author_display_name?: string | null;
  is_staff?: boolean | null;
  sender_type?: string | null;
  body?: string | null;
  created_at?: number | string | null;
  updated_at?: number | string | null;
}

export interface FeedbackTicketSummaryResponse {
  ticket_id: string;
  device_mid?: string;
  title?: string | null;
  status?: string | null;
  external_url?: string | null;
  comment_count?: number | null;
  latest_reply?: FeedbackLatestReplyResponse | null;
  upload_token?: string | null;
  attachments_enabled?: boolean | null;
  created_at?: number | string | null;
  updated_at?: number | string | null;
}

export interface FeedbackTicketDetailResponse extends FeedbackTicketSummaryResponse {
  content?: {
    description?: string | null;
    category?: string | null;
    function?: string | null;
    severity?: string | null;
  } | null;
  environment?: Record<string, unknown> | null;
  attachments?: FeedbackAttachmentResponse[] | null;
  messages?: FeedbackMessageResponse[] | null;
}

export interface FeedbackMessageResponse {
  message_id: string;
  ticket_id?: string;
  sender_type?: string | null;
  author_display_name?: string | null;
  content?: { text?: string | null } | null;
  attachments?: FeedbackAttachmentResponse[] | null;
  created_at?: number | string | null;
  updated_at?: number | string | null;
}

export interface FeedbackAttachmentResponse {
  attachment_id?: string | number | null;
  id?: string | number | null;
  file_name?: string | null;
  filename?: string | null;
  size?: number | null;
  content_type?: string | null;
  download_url?: string | null;
  preview_url?: string | null;
  created_at?: number | string | null;
}

export function mapCreatedTicket(
  ticket: FeedbackTicketSummaryResponse,
  input: CreateFeedbackTicketInput,
): FeedbackTicketDetail {
  const createdAt = normalizeFeedbackTime(ticket.created_at);
  const detail: FeedbackTicketDetail = {
    id: ticket.ticket_id,
    title: input.title,
    type: input.type,
    status: mapFeedbackStatus(ticket.status),
    ...(readString(ticket.external_url) ? { external_url: readString(ticket.external_url) } : {}),
    created_at: createdAt,
    updated_at: normalizeFeedbackTime(ticket.updated_at, createdAt),
    description: input.description,
    attachments: [],
    comments: [],
    events: [],
  };
  assignOptionalTicketFields(detail, {
    severity: input.severity,
    module: input.module,
    framework: input.framework,
    reporter: input.reporter ?? null,
    device: input.device ?? null,
  });
  return detail;
}

export function mapTicketSummary(ticket: FeedbackTicketSummaryResponse): FeedbackTicketSummary {
  const createdAt = normalizeFeedbackTime(ticket.created_at);
  const commentCount =
    typeof ticket.comment_count === "number" &&
    Number.isFinite(ticket.comment_count) &&
    ticket.comment_count >= 0
      ? Math.floor(ticket.comment_count)
      : undefined;
  const latestReply = mapLatestReply(ticket.latest_reply);
  return {
    id: ticket.ticket_id,
    title: readString(ticket.title) ?? ticket.ticket_id,
    type: "bug",
    status: mapFeedbackStatus(ticket.status),
    ...(readString(ticket.external_url) ? { external_url: readString(ticket.external_url) } : {}),
    ...(commentCount !== undefined ? { comment_count: commentCount } : {}),
    ...(latestReply !== undefined ? { latest_reply: latestReply } : {}),
    created_at: createdAt,
    updated_at: normalizeFeedbackTime(ticket.updated_at, createdAt),
  };
}

export function mapTicketDetail(ticket: FeedbackTicketDetailResponse): FeedbackTicketDetail {
  const summary = mapTicketSummary(ticket);
  const type = parseFeedbackTicketType(ticket.content?.category, summary.type);
  const severity = parseFeedbackTicketSeverity(ticket.content?.severity);
  const device = environmentToDeviceInfo(ticket.environment);
  const comments = (ticket.messages ?? []).map((message, index) =>
    mapMessageToComment(message, index + 1),
  );
  const derivedLatestReply = summary.latest_reply ?? deriveLatestReplyFromMessages(ticket.messages);
  const derivedCommentCount =
    summary.comment_count ?? (comments.length > 0 ? comments.length : undefined);
  const detail: FeedbackTicketDetail = {
    ...summary,
    ...(derivedCommentCount !== undefined ? { comment_count: derivedCommentCount } : {}),
    ...(derivedLatestReply !== undefined ? { latest_reply: derivedLatestReply } : {}),
    type,
    description: readString(ticket.content?.description) ?? "",
    attachments: (ticket.attachments ?? []).map((attachment, index) =>
      mapAttachment(attachment, index + 1),
    ),
    comments,
    events: buildDetailEvents(summary.created_at, comments),
  };
  assignOptionalTicketFields(detail, { severity, device });
  return detail;
}

export function mapMessageToComment(
  message: FeedbackMessageResponse,
  fallbackId: number,
): FeedbackComment {
  const senderType = readString(message.sender_type);
  return {
    id: toStableNumericId(message.message_id, fallbackId),
    // 补充消息附件必须使用原始 message_id 请求上传凭证，数字展示 id 不能反推后端 ID。
    message_id: message.message_id,
    author_display_name: readString(message.author_display_name) ?? null,
    body: readString(message.content?.text) ?? "",
    is_staff: senderType === "staff" || senderType === "admin",
    attachments: (message.attachments ?? []).map((attachment, index) =>
      mapAttachmentToCommentAttachment(attachment, index + 1),
    ),
    created_at: normalizeFeedbackTime(message.created_at),
  };
}

function assignOptionalTicketFields(
  target: FeedbackTicketDetail,
  fields: {
    severity?: FeedbackTicketSeverity;
    module?: FeedbackTicketDetail["module"];
    framework?: FeedbackTicketFramework;
    reporter?: FeedbackTicketDetail["reporter"];
    device?: FeedbackDeviceInfo | null;
  },
): void {
  if (fields.severity) target.severity = fields.severity;
  if (fields.module) target.module = fields.module;
  if (fields.framework) target.framework = fields.framework;
  if (fields.reporter !== undefined) target.reporter = fields.reporter;
  if (fields.device !== undefined) target.device = fields.device;
}

function buildDetailEvents(createdAt: string, comments: FeedbackComment[]): FeedbackTicketEvent[] {
  const events: FeedbackTicketEvent[] = [
    {
      id: 1,
      type: "created",
      summary: "已提交",
      created_at: createdAt,
    },
  ];
  comments.forEach((comment, index) => {
    events.push({
      id: index + 2,
      type: comment.is_staff ? "staff_replied" : "user_replied",
      summary: comment.is_staff ? "客服已回复" : "用户补充了反馈",
      payload: { comment_id: comment.id },
      created_at: comment.created_at,
    });
  });
  return events;
}

function mapLatestReply(
  raw: FeedbackLatestReplyResponse | null | undefined,
): FeedbackTicketLatestReply | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const body = readString(raw.body);
  if (!body) return null;
  const rawId = raw.message_id;
  const messageId =
    typeof rawId === "number" || typeof rawId === "string" ? String(rawId).trim() : "";
  if (!messageId) return null;
  const createdAt = normalizeFeedbackTime(raw.created_at);
  const senderType = readString(raw.sender_type);
  const isStaff =
    typeof raw.is_staff === "boolean"
      ? raw.is_staff
      : senderType === "staff" || senderType === "admin";
  return {
    message_id: messageId,
    author: readString(raw.author) ?? readString(raw.author_display_name) ?? null,
    is_staff: isStaff,
    body,
    created_at: createdAt,
    updated_at: normalizeFeedbackTime(raw.updated_at, createdAt),
  };
}

function deriveLatestReplyFromMessages(
  messages: FeedbackMessageResponse[] | null | undefined,
): FeedbackTicketLatestReply | undefined {
  if (!Array.isArray(messages) || messages.length === 0) {
    return undefined;
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const body = readString(message?.content?.text);
    const messageId = readString(message?.message_id);
    if (!message || !body || !messageId) continue;
    const senderType = readString(message.sender_type);
    const createdAt = normalizeFeedbackTime(message.created_at);
    return {
      message_id: messageId,
      author: readString(message.author_display_name) ?? null,
      is_staff: senderType === "staff" || senderType === "admin",
      body,
      created_at: createdAt,
      updated_at: normalizeFeedbackTime(message.updated_at, createdAt),
    };
  }
  return undefined;
}

function mapAttachment(
  attachment: FeedbackAttachmentResponse,
  fallbackId: number,
): FeedbackAttachment {
  const filename =
    readString(attachment.file_name) ?? readString(attachment.filename) ?? "attachment";
  const contentType = readString(attachment.content_type);
  return {
    id: toStableNumericId(attachment.attachment_id ?? attachment.id, fallbackId),
    kind: inferAttachmentKind(filename, contentType),
    filename,
    size: typeof attachment.size === "number" ? attachment.size : 0,
    redacted: false,
    content_type: contentType ?? null,
    download_url: readString(attachment.download_url) ?? null,
    preview_url: readString(attachment.preview_url) ?? null,
    created_at: normalizeFeedbackTime(attachment.created_at),
  };
}

function mapAttachmentToCommentAttachment(
  attachment: FeedbackAttachmentResponse,
  fallbackId: number,
): FeedbackCommentAttachment {
  const mapped = mapAttachment(attachment, fallbackId);
  return {
    id: mapped.id,
    filename: mapped.filename,
    size: mapped.size,
    content_type: mapped.content_type,
    download_url: mapped.download_url,
    preview_url: mapped.preview_url,
  };
}

function inferAttachmentKind(
  filename: string,
  contentType?: string | null,
): FeedbackAttachmentKind {
  if (contentType?.startsWith("image/")) return "image";
  if (/\.zip$/i.test(filename)) return "log";
  if (/\.(?:png|jpe?g|gif|webp|bmp)$/i.test(filename)) return "image";
  return "other";
}

function mapFeedbackStatus(status: unknown): FeedbackTicketStatus {
  // 网关会将 GitHub Issue 原生状态细分映射为中文状态枚举，这里必须完整透传而非全部回落到「已提交」。
  switch (readString(status)?.toLowerCase()) {
    case "resolved":
    case "已解决":
      return "已解决";
    case "released":
    case "已上线":
      return "已上线";
    case "closed":
    case "已归档":
      return "已归档";
    case "答复关闭":
      return "答复关闭";
    case "rejected":
    case "not_planned":
    case "已拒绝":
      return "已拒绝";
    case "in_progress":
    case "in progress":
    case "in_review":
    case "in review":
    case "开发中":
      return "开发中";
    case "accepted":
    case "todo":
    case "已采纳":
      return "已采纳";
    case "need_info":
    case "信息不足":
      return "信息不足";
    case "submitted":
    case "待评估":
    case "已提交":
    default:
      return "已提交";
  }
}

function parseFeedbackTicketType(value: unknown, fallback: FeedbackTicketType): FeedbackTicketType {
  switch (readString(value)) {
    case "usage":
      return "usage";
    case "feature":
      return "feature";
    case "performance":
      return "performance";
    case "bug":
      return "bug";
    default:
      return fallback;
  }
}

function parseFeedbackTicketSeverity(value: unknown): FeedbackTicketSeverity | undefined {
  switch (readString(value)) {
    case "P1-高":
      return "P1-高";
    case "P2-中":
      return "P2-中";
    case "P3-低":
      return "P3-低";
    default:
      return undefined;
  }
}
