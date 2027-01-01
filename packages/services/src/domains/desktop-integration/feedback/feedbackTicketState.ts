import type {
  FeedbackTicketLatestReply,
  FeedbackTicketStatus,
  FeedbackTicketSummary,
  FeedbackTicketUnreadReason,
  FeedbackUnreadSummary,
} from "@lcode/shared";

const UPDATED_AT_DRIFT_TOLERANCE_MS = 1_000;

export interface StoredFeedbackTicket extends FeedbackTicketSummary {
  deviceMid: string;
  /** 用户最近一次在客户端查看该工单时已知的状态水位 */
  seen_status?: FeedbackTicketStatus;
  /** 用户最近一次查看或创建该工单时已知的更新时间水位 */
  seen_updated_at?: string;
  /** 用户最近一次查看时已知的公开回复总数 */
  seen_comment_count?: number;
  /** 用户最近一次查看时已知的最新回复 ID */
  seen_latest_reply_id?: string | null;
}

export function mergeRemoteFeedbackTicket(
  local: StoredFeedbackTicket,
  remote: FeedbackTicketSummary,
): { changed: boolean; ticket: StoredFeedbackTicket } {
  // 兼容旧版 tickets.json：未保存 seen_* 水位时，以本地原 status/updated_at 和 0 评论为基线，
  // 这样升级后首次拉取到维护者回复或状态变更就能立刻触发未读提醒。
  const seenStatus = local.seen_status ?? local.status;
  const seenUpdatedAt = local.seen_updated_at ?? local.updated_at;
  const seenCommentCount = local.seen_comment_count ?? 0;
  const seenReplyId = local.seen_latest_reply_id ?? null;

  const nextStatus = remote.status;
  const nextExternalUrl = remote.external_url ?? local.external_url;
  const nextUpdatedAt = pickNewerTime(local.updated_at, remote.updated_at);
  const nextCommentCount =
    remote.comment_count !== undefined ? remote.comment_count : local.comment_count;
  const nextLatestReply =
    remote.latest_reply !== undefined ? remote.latest_reply : local.latest_reply;

  const seenUpdatedMs = parseTimestampMs(seenUpdatedAt);
  const remoteUpdatedMs = parseTimestampMs(nextUpdatedAt);
  const replyUpdatedMs = parseTimestampMs(
    nextLatestReply?.updated_at ?? nextLatestReply?.created_at,
  );

  const hasNewReply =
    (nextCommentCount !== undefined && nextCommentCount > seenCommentCount) ||
    Boolean(nextLatestReply && nextLatestReply.message_id !== seenReplyId) ||
    Boolean(
      nextLatestReply &&
      replyUpdatedMs !== null &&
      seenUpdatedMs !== null &&
      replyUpdatedMs > seenUpdatedMs + UPDATED_AT_DRIFT_TOLERANCE_MS,
    );
  const hasStatusChange = nextStatus !== seenStatus;
  // 旧版未升级的网关不会返回 comment_count/latest_reply，此时以远端 updated_at 推进作为兜底未读依据。
  const hasLegacyFallbackUpdate =
    remote.comment_count === undefined &&
    remote.latest_reply === undefined &&
    remoteUpdatedMs !== null &&
    seenUpdatedMs !== null &&
    remoteUpdatedMs > seenUpdatedMs + UPDATED_AT_DRIFT_TOLERANCE_MS;

  const nextUnread = hasNewReply || hasStatusChange || hasLegacyFallbackUpdate;
  const nextUnreadReason: FeedbackTicketUnreadReason | null = hasNewReply
    ? "reply"
    : hasStatusChange
      ? "status"
      : hasLegacyFallbackUpdate
        ? "updated"
        : null;

  const nextTicket: StoredFeedbackTicket = {
    ...local,
    status: nextStatus,
    ...(nextExternalUrl ? { external_url: nextExternalUrl } : {}),
    updated_at: nextUpdatedAt,
    ...(nextCommentCount !== undefined ? { comment_count: nextCommentCount } : {}),
    ...(nextLatestReply !== undefined ? { latest_reply: nextLatestReply } : {}),
    unread: nextUnread,
    unread_reason: nextUnreadReason,
    seen_status: seenStatus,
    seen_updated_at: seenUpdatedAt,
    seen_comment_count: seenCommentCount,
    seen_latest_reply_id: seenReplyId,
  };

  const changed =
    nextTicket.status !== local.status ||
    nextTicket.external_url !== local.external_url ||
    nextTicket.updated_at !== local.updated_at ||
    nextTicket.comment_count !== local.comment_count ||
    !isSameLatestReply(nextTicket.latest_reply, local.latest_reply) ||
    Boolean(nextTicket.unread) !== Boolean(local.unread) ||
    (nextTicket.unread_reason ?? null) !== (local.unread_reason ?? null) ||
    nextTicket.seen_status !== local.seen_status ||
    nextTicket.seen_updated_at !== local.seen_updated_at ||
    nextTicket.seen_comment_count !== local.seen_comment_count ||
    (nextTicket.seen_latest_reply_id ?? null) !== (local.seen_latest_reply_id ?? null);

  return { changed, ticket: nextTicket };
}

export function buildFeedbackUnreadSummary(
  tickets: readonly StoredFeedbackTicket[],
): FeedbackUnreadSummary {
  const unreadTickets = tickets
    .filter((ticket) => Boolean(ticket.unread))
    .sort((left, right) => right.updated_at.localeCompare(left.updated_at));
  const latest = unreadTickets[0];
  return {
    unreadCount: unreadTickets.length,
    unreadTicketIds: unreadTickets.map((ticket) => ticket.id),
    latestTicketId: latest?.id ?? null,
    latestUnreadReason: latest?.unread_reason ?? (latest ? "updated" : null),
  };
}

export function toPublicFeedbackTicketSummary(ticket: StoredFeedbackTicket): FeedbackTicketSummary {
  const {
    deviceMid: _deviceMid,
    seen_status: _seenStatus,
    seen_updated_at: _seenUpdatedAt,
    seen_comment_count: _seenCommentCount,
    seen_latest_reply_id: _seenLatestReplyId,
    ...publicSummary
  } = ticket;
  return publicSummary;
}

export function migrateStoredFeedbackTicket(ticket: StoredFeedbackTicket): StoredFeedbackTicket {
  // 3.3.5 将「待评估」重命名为「已提交」，旧版匿名反馈仍会把旧值留在 tickets.json；
  // 读取时不迁移或放行未知值会让状态元数据查找返回 undefined，点击「我的反馈」后渲染崩溃。
  const status = String(ticket.status);
  const normalizedStatus: FeedbackTicketStatus =
    status === "待评估" || !isFeedbackTicketStatus(status) ? "已提交" : status;
  const seenStatus =
    ticket.seen_status && isFeedbackTicketStatus(String(ticket.seen_status))
      ? ticket.seen_status
      : undefined;
  return {
    ...ticket,
    status: normalizedStatus,
    ...(seenStatus ? { seen_status: seenStatus } : { seen_status: undefined }),
  };
}

export function isStoredFeedbackTicket(value: unknown): value is StoredFeedbackTicket {
  if (!isObjectRecord(value)) {
    return false;
  }
  return (
    typeof value.deviceMid === "string" &&
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.type === "string" &&
    typeof value.status === "string" &&
    (value.external_url === undefined ||
      value.external_url === null ||
      typeof value.external_url === "string") &&
    typeof value.created_at === "string" &&
    typeof value.updated_at === "string"
  );
}

export function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSameLatestReply(
  left: FeedbackTicketLatestReply | null | undefined,
  right: FeedbackTicketLatestReply | null | undefined,
): boolean {
  if (!left && !right) return true;
  if (!left || !right) return false;
  return (
    left.message_id === right.message_id &&
    left.author === right.author &&
    left.is_staff === right.is_staff &&
    left.body === right.body &&
    left.created_at === right.created_at &&
    (left.updated_at ?? null) === (right.updated_at ?? null)
  );
}

function parseTimestampMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function pickNewerTime(currentIso: string, candidateIso: string): string {
  const currentMs = parseTimestampMs(currentIso);
  const candidateMs = parseTimestampMs(candidateIso);
  if (candidateMs === null) return currentIso;
  if (currentMs === null) return candidateIso;
  return candidateMs > currentMs ? candidateIso : currentIso;
}

function isFeedbackTicketStatus(status: string): status is FeedbackTicketStatus {
  switch (status) {
    case "已提交":
    case "信息不足":
    case "已采纳":
    case "答复关闭":
    case "已归档":
    case "已拒绝":
    case "开发中":
    case "已解决":
    case "已上线":
      return true;
    default:
      return false;
  }
}
