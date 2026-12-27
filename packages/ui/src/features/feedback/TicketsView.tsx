import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  CopyIcon,
  ExternalLink,
  Inbox,
  LightbulbIcon,
  Loader2,
  PlusCircle,
  RefreshCcw,
  Trash2,
} from "lucide-react";
import {
  resolveFeedbackTicketExternalUrl,
  TID_FEEDBACK_TICKET_DELETE_LOCAL,
  TID_FEEDBACK_TICKET_OPEN_EXTERNAL,
  type FeedbackTicketSummary,
  type IPlatformService,
} from "@lcode/shared";
import type { IFeedbackService } from "@lcode/services";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { TooltipButton } from "@/components/controls/TooltipButton.js";
import { cn } from "@/shared/lib/utils.js";
import { FeedbackErrorTip, StatusIndicator } from "./FeedbackBadges.js";
import { ScrollFadeViewport } from "@/components/ui/scroll-fade-viewport.js";
import { useFeedbackStore } from "./feedbackStore.js";
import { formatRelativeTime } from "./feedbackUserView.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";
import { logger } from "@/shared/lib/logger.js";

export function TicketsView({
  feedbackService,
  platform,
  onCreateNew,
}: {
  feedbackService: IFeedbackService;
  platform: IPlatformService;
  onCreateNew: () => void;
}) {
  const selectedTicketId = useFeedbackStore((state) => state.selectedTicketId);
  const setSelectedTicketId = useFeedbackStore((state) => state.setSelectedTicketId);
  const { intl } = useLCodeIntl();
  const formatMessage = intl.formatMessage;
  const copiedResetTimerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);
  const [items, setItems] = useState<FeedbackTicketSummary[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedTicketId, setCopiedTicketId] = useState<string | null>(null);
  const [deletingTicketId, setDeletingTicketId] = useState<string | null>(null);

  const loadList = useCallback(
    async (refreshStatuses = false) => {
      setLoadingList(true);
      setError(null);
      try {
        const result = await feedbackService.list({
          mine: true,
          limit: 50,
          refreshStatuses,
        });
        setItems(result.items);
      } catch (loadError) {
        setError(getErrorMessage(loadError));
      } finally {
        setLoadingList(false);
      }
    },
    [feedbackService],
  );

  useEffect(() => {
    void loadList(false);
  }, [loadList]);

  useEffect(() => {
    return () => {
      if (copiedResetTimerRef.current !== null) {
        globalThis.clearTimeout(copiedResetTimerRef.current);
      }
    };
  }, []);

  const handleCopyTicketId = useCallback(
    (ticketId: string) => {
      const writePromise = platform.writeClipboardText
        ? platform.writeClipboardText(ticketId)
        : typeof navigator !== "undefined" && navigator.clipboard?.writeText
          ? navigator.clipboard.writeText(ticketId)
          : null;
      if (!writePromise) {
        logger.warn(formatMessage({ id: "feedback.detail.issueCopyFailed" }), {
          issueId: ticketId,
          reason: "clipboard-unavailable",
        });
        return;
      }
      void writePromise.then(
        () => {
          setCopiedTicketId(ticketId);
          if (copiedResetTimerRef.current !== null) {
            globalThis.clearTimeout(copiedResetTimerRef.current);
          }
          copiedResetTimerRef.current = globalThis.setTimeout(() => {
            setCopiedTicketId(null);
            copiedResetTimerRef.current = null;
          }, 1600);
        },
        (copyError: unknown) => {
          logger.warn(formatMessage({ id: "feedback.detail.issueCopyFailed" }), {
            issueId: ticketId,
            error: copyError instanceof Error ? copyError.message : String(copyError),
          });
        },
      );
    },
    [formatMessage, platform],
  );

  const handleOpenExternal = useCallback(
    (ticket: FeedbackTicketSummary) => {
      platform.openExternal(resolveFeedbackTicketExternalUrl(ticket));
    },
    [platform],
  );

  const handleDeleteLocal = useCallback(
    async (ticketId: string) => {
      setDeletingTicketId(ticketId);
      setError(null);
      try {
        await feedbackService.deleteLocal(ticketId);
        setItems((current) => current.filter((item) => item.id !== ticketId));
        if (selectedTicketId === ticketId) {
          setSelectedTicketId(null);
        }
        toast(formatMessage({ id: "feedback.tickets.deleteLocalSuccess" }), { durationMs: 2400 });
      } catch (deleteError) {
        // 删除失败时保留目标行可见，向用户明确提示失败原因。
        const detail = getErrorMessage(deleteError);
        const failedLabel = formatMessage({ id: "feedback.tickets.deleteLocalFailed" });
        setError(`${failedLabel}: ${detail}`);
        toast(failedLabel, { durationMs: 3000 });
      } finally {
        setDeletingTicketId((current) => (current === ticketId ? null : current));
      }
    },
    [feedbackService, formatMessage, selectedTicketId, setSelectedTicketId],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-popover">
      {loadingList && items.length === 0 ? (
        <TicketsInitialLoadingState />
      ) : (
        <ScrollFadeViewport className="px-6 pb-4 pt-3">
          {error ? (
            <div className="pb-2">
              <FeedbackErrorTip message={error} />
            </div>
          ) : null}
          {!loadingList && items.length === 0 && !error ? (
            <EmptyState onCreateNew={onCreateNew} />
          ) : null}
          <FeedbackTicketList
            items={items}
            selectedTicketId={selectedTicketId}
            copiedTicketId={copiedTicketId}
            deletingTicketId={deletingTicketId}
            onCopyTicketId={handleCopyTicketId}
            onOpenExternal={handleOpenExternal}
            onDeleteLocal={(ticketId) => {
              void handleDeleteLocal(ticketId);
            }}
          />
          {loadingList && items.length > 0 ? (
            <div className="flex items-center justify-center py-2 text-ui-xs text-foreground-subtle">
              <Loader2 className="mr-1.5 size-3 animate-spin" />
              {formatMessage({ id: "common.loading" })}
            </div>
          ) : null}
        </ScrollFadeViewport>
      )}
      <div className="flex shrink-0 items-center justify-between gap-2 px-6 pb-6 pt-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          onClick={() => void loadList(true)}
          disabled={loadingList}
          aria-label={formatMessage({ id: "common.refresh" })}
          className="rounded-xl text-foreground-subtle hover:text-foreground"
        >
          {loadingList ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <RefreshCcw className="size-4" />
          )}
        </Button>
        <Button size="lg" onClick={onCreateNew} className="rounded-lg">
          <PlusCircle />
          {formatMessage({ id: "feedback.tickets.newFeedback" })}
        </Button>
      </div>
    </div>
  );
}

function TicketsInitialLoadingState() {
  const { intl } = useLCodeIntl();
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 py-8 text-center text-ui-base text-foreground-subtle">
      <Loader2 className="size-4 animate-spin text-primary" />
      <span>{intl.formatMessage({ id: "common.loading" })}</span>
    </div>
  );
}

function FeedbackTicketList({
  items,
  selectedTicketId,
  copiedTicketId,
  deletingTicketId,
  onCopyTicketId,
  onOpenExternal,
  onDeleteLocal,
}: {
  items: FeedbackTicketSummary[];
  selectedTicketId: string | null;
  copiedTicketId: string | null;
  deletingTicketId: string | null;
  onCopyTicketId: (ticketId: string) => void;
  onOpenExternal: (ticket: FeedbackTicketSummary) => void;
  onDeleteLocal: (ticketId: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const formatMessage = intl.formatMessage;
  if (items.length === 0) return null;

  const openExternalLabel = formatMessage({ id: "feedback.tickets.openExternal" });
  const deleteLocalLabel = formatMessage({ id: "feedback.tickets.deleteLocal" });

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="hidden grid-cols-[6.5rem_minmax(0,1fr)_12.5rem] gap-3 border-b border-border px-3 py-2 text-ui-xs font-medium text-foreground-subtle md:grid">
        <span>{formatMessage({ id: "feedback.tickets.column.status" })}</span>
        <span>{formatMessage({ id: "feedback.tickets.column.description" })}</span>
        <span className="text-right">
          {formatMessage({ id: "feedback.tickets.column.actions" })}
        </span>
      </div>
      <ul className="divide-y divide-border">
        {items.map((item) => {
          const selected = selectedTicketId === item.id;
          const copied = copiedTicketId === item.id;
          const deleting = deletingTicketId === item.id;
          const copyLabel = formatMessage({
            id: copied ? "feedback.detail.issueCopied" : "feedback.detail.issueCopy",
          });
          return (
            <li
              key={item.id}
              className={cn(
                "grid gap-2 px-3 py-2.5 md:grid-cols-[6.5rem_minmax(0,1fr)_12.5rem] md:items-center md:gap-3",
                selected ? "bg-card-selected" : "bg-card",
              )}
            >
              <div className="flex min-w-0 items-center justify-between gap-2 md:block">
                <StatusIndicator status={item.status} />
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
                  {copied ? (
                    <Check className="size-3.5 text-success" />
                  ) : (
                    <CopyIcon className="size-3.5" />
                  )}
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
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function EmptyState({ onCreateNew }: { onCreateNew: () => void }) {
  const { intl } = useLCodeIntl();
  const formatMessage = intl.formatMessage;
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-4 pt-12 text-center">
      <div className="flex size-9 items-center justify-center rounded-lg border border-border bg-card">
        <Inbox className="size-4 text-foreground-subtle" />
      </div>
      <div className="text-ui-base font-medium text-foreground">
        {formatMessage({ id: "feedback.tickets.empty.title" })}
      </div>
      <p className="text-ui-base leading-5 text-foreground-subtle">
        {formatMessage({ id: "feedback.tickets.empty.description" })}
      </p>
      <Button size="sm" variant="outline" onClick={onCreateNew} className="mt-1 rounded-lg">
        <PlusCircle />
        {formatMessage({ id: "feedback.tickets.empty.action" })}
      </Button>
    </div>
  );
}
