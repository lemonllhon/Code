import {
  Check,
  CopyIcon,
  ExternalLink,
  LightbulbIcon,
  Loader2,
  MessageSquareText,
  Trash2,
} from "lucide-react";
import {
  TID_FEEDBACK_TICKET_DELETE_LOCAL,
  TID_FEEDBACK_TICKET_OPEN_EXTERNAL,
  TID_FEEDBACK_TICKET_REPLY_PREVIEW,
  TID_FEEDBACK_TICKET_UNREAD_BADGE,
  type FeedbackTicketSummary,
} from "@lcode/shared";
import { TooltipButton } from "@/components/controls/TooltipButton.js";
import { cn } from "@/shared/lib/utils.js";
import { StatusIndicator } from "./FeedbackBadges.js";
import { formatRelativeTime } from "./feedbackUserView.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function FeedbackTicketListItem({
  item,
  selected,
  highlightedUnread,
  copied,
  deleting,
  openExternalLabel,
  deleteLocalLabel,
  onCopyTicketId,
  onOpenExternal,
  onDeleteLocal,
}: {
  item: FeedbackTicketSummary;
  selected: boolean;
  highlightedUnread: boolean;
  copied: boolean;
  deleting: boolean;
  openExternalLabel: string;
  deleteLocalLabel: string;
  onCopyTicketId: (ticketId: string) => void;
  onOpenExternal: (ticket: FeedbackTicketSummary) => void;
  onDeleteLocal: (ticketId: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const formatMessage = intl.formatMessage;
  const copyLabel = formatMessage({
    id: copied ? "feedback.detail.issueCopied" : "feedback.detail.issueCopy",
  });
  const latestReply = item.latest_reply;
  const replyCount = item.comment_count ?? (latestReply ? 1 : 0);

  return (
    <li
      className={cn(
        "grid gap-2 px-3 py-2.5 md:grid-cols-[6.5rem_minmax(0,1fr)_9.5rem] md:items-start md:gap-x-3 md:gap-y-2",
        selected ? "bg-card-selected" : "bg-card",
        highlightedUnread && "bg-emerald-500/[0.06] shadow-[inset_3px_0_0_#10b981]",
      )}
    >
      <div className="flex min-w-0 items-center justify-between gap-2 md:flex-col md:items-start md:gap-1 md:pt-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusIndicator status={item.status} />
          {highlightedUnread ? (
            <span
              data-testid={TID_FEEDBACK_TICKET_UNREAD_BADGE}
              className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-ui-xs font-medium text-emerald-700 dark:text-emerald-300"
            >
              <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
              {formatMessage({ id: "feedback.tickets.unreadBadge" })}
            </span>
          ) : null}
        </div>
        <span className="shrink-0 text-ui-xs text-foreground-subtle md:hidden">
          {formatRelativeTime(item.created_at, formatMessage)}
        </span>
      </div>

      <div className="min-w-0">
        <button
          type="button"
          onClick={() => onOpenExternal(item)}
          className="line-clamp-2 w-full text-left text-ui-base leading-5 text-foreground hover:underline focus-visible:outline-none focus-visible:underline md:truncate"
        >
          {item.type === "feature" && (
            <span
              data-testid="feedback-suggestion-tag"
              title={formatMessage({ id: "feedback.suggestion.title" })}
              className="mr-1 inline-flex align-text-bottom text-foreground-subtle"
            >
              <LightbulbIcon
                aria-label={formatMessage({ id: "feedback.suggestion.title" })}
                className="size-4"
              />
            </span>
          )}
          {item.title}
        </button>
        <div className="mt-1 hidden text-ui-xs text-foreground-subtle md:block">
          {formatRelativeTime(item.created_at, formatMessage)}
        </div>
      </div>

      <div className="flex min-w-0 items-center justify-end gap-1">
        <span className="shrink-0 text-ui-xs text-foreground-subtle md:hidden">
          {formatMessage({ id: "feedback.tickets.issuePrefix" })}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-ui-xs text-foreground md:text-right">
          {item.id}
        </span>
        <TooltipButton
          type="button"
          size="icon-sm"
          variant="ghost"
          data-testid={TID_FEEDBACK_TICKET_OPEN_EXTERNAL}
          aria-label={openExternalLabel}
          hint={openExternalLabel}
          onClick={() => onOpenExternal(item)}
          className="shrink-0 text-foreground-subtle hover:text-foreground"
        >
          <ExternalLink className="size-3.5" />
        </TooltipButton>
        <TooltipButton
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={copyLabel}
          hint={copyLabel}
          onClick={() => onCopyTicketId(item.id)}
          className="shrink-0 text-foreground-subtle hover:text-foreground"
        >
          {copied ? <Check className="size-3.5 text-success" /> : <CopyIcon className="size-3.5" />}
        </TooltipButton>
        <TooltipButton
          type="button"
          size="icon-sm"
          variant="ghost"
          data-testid={TID_FEEDBACK_TICKET_DELETE_LOCAL}
          aria-label={deleteLocalLabel}
          hint={deleteLocalLabel}
          disabled={deleting}
          onClick={() => onDeleteLocal(item.id)}
          className="shrink-0 text-foreground-subtle hover:text-destructive"
        >
          {deleting ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Trash2 className="size-3.5" />
          )}
        </TooltipButton>
      </div>

      {latestReply ? (
        <button
          type="button"
          data-testid={TID_FEEDBACK_TICKET_REPLY_PREVIEW}
          onClick={() => onOpenExternal(item)}
          className={cn(
            "flex w-full min-w-0 flex-col gap-1 rounded-md border px-2.5 py-1.5 text-left transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused md:col-span-2 md:col-start-2",
            latestReply.is_staff
              ? "border-emerald-500/35 bg-emerald-500/[0.07]"
              : "border-border bg-surface/60",
          )}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-ui-xs">
            <MessageSquareText
              className={cn(
                "size-3 shrink-0",
                latestReply.is_staff
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-foreground-subtle",
              )}
            />
            <span
              className={cn(
                "font-medium",
                latestReply.is_staff
                  ? "text-emerald-700 dark:text-emerald-300"
                  : "text-foreground-subtle",
              )}
            >
              {formatMessage({
                id: latestReply.is_staff
                  ? "feedback.tickets.officialReply"
                  : "feedback.tickets.communityReply",
              })}
            </span>
            {latestReply.author ? (
              <span className="truncate text-foreground-subtlest">{latestReply.author}</span>
            ) : null}
            <span className="text-foreground-subtlest">
              {formatRelativeTime(latestReply.updated_at ?? latestReply.created_at, formatMessage)}
            </span>
            {replyCount > 1 ? (
              <span className="ml-auto shrink-0 text-foreground-subtlest">
                {formatMessage(
                  { id: "feedback.tickets.replyCount" },
                  { count: String(replyCount) },
                )}
              </span>
            ) : null}
          </div>
          <p className="line-clamp-2 break-words text-ui-sm leading-5 text-foreground">
            {latestReply.body}
          </p>
        </button>
      ) : null}
    </li>
  );
}
