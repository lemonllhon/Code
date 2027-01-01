import { useCallback, useEffect, useRef, useState } from "react";
import { Inbox, Loader2, PlusCircle, RefreshCcw } from "lucide-react";
import {
  resolveFeedbackTicketExternalUrl,
  type FeedbackTicketSummary,
  type IPlatformService,
} from "@lcode/shared";
import type { IFeedbackService } from "@lcode/services";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { FeedbackErrorTip } from "./FeedbackBadges.js";
import { FeedbackTicketListItem } from "./FeedbackTicketListItem.js";
import { ScrollFadeViewport } from "@/components/ui/scroll-fade-viewport.js";
import { useFeedbackStore } from "./feedbackStore.js";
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
  const setUnreadSummary = useFeedbackStore((state) => state.setUnreadSummary);
  const { intl } = useLCodeIntl();
  const formatMessage = intl.formatMessage;
  const copiedResetTimerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);
  const loadSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const [items, setItems] = useState<FeedbackTicketSummary[]>([]);
  const [highlightedUnreadIds, setHighlightedUnreadIds] = useState<Set<string>>(() => new Set());
  const [loadingList, setLoadingList] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedTicketId, setCopiedTicketId] = useState<string | null>(null);
  const [deletingTicketId, setDeletingTicketId] = useState<string | null>(null);

  const acknowledgeDisplayedTickets = useCallback(
    (displayedItems: readonly FeedbackTicketSummary[]) => {
      const unreadIds = displayedItems.filter((item) => item.unread).map((item) => item.id);
      if (unreadIds.length > 0) {
        // 本次查看期间保留「新动态」高亮方便定位，同时立即推进宿主已读水位使外部绿点消失。
        setHighlightedUnreadIds((current) => {
          const next = new Set(current);
          for (const id of unreadIds) {
            next.add(id);
          }
          return next;
        });
      }
      if (displayedItems.length === 0 || typeof feedbackService.markRead !== "function") {
        return;
      }
      const hasAnyUnread =
        unreadIds.length > 0 || useFeedbackStore.getState().unreadSummary.unreadCount > 0;
      if (!hasAnyUnread) {
        return;
      }
      void feedbackService
        .markRead(displayedItems.map((item) => item.id))
        .then((summary) => {
          if (mountedRef.current) {
            setUnreadSummary(summary);
          }
        })
        .catch(() => {});
    },
    [feedbackService, setUnreadSummary],
  );

  const loadList = useCallback(
    async (refreshStatuses = false) => {
      const seq = loadSeqRef.current + 1;
      loadSeqRef.current = seq;
      setLoadingList(true);
      setError(null);
      try {
        const result = await feedbackService.list({
          mine: true,
          limit: 50,
          refreshStatuses,
        });
        if (!mountedRef.current || loadSeqRef.current !== seq) return;
        setItems(result.items);
        acknowledgeDisplayedTickets(result.items);
      } catch (loadError) {
        if (!mountedRef.current || loadSeqRef.current !== seq) return;
        setError(getErrorMessage(loadError));
      } finally {
        if (mountedRef.current && loadSeqRef.current === seq) {
          setLoadingList(false);
        }
      }
    },
    [acknowledgeDisplayedTickets, feedbackService],
  );

  useEffect(() => {
    mountedRef.current = true;
    void (async () => {
      await loadList(false);
      if (!mountedRef.current || typeof feedbackService.syncUpdates !== "function") {
        return;
      }
      try {
        const syncResult = await feedbackService.syncUpdates();
        if (!mountedRef.current) return;
        if (syncResult.unreadCount > 0) {
          await loadList(false);
        }
      } catch (syncError) {
        logger.debug("Feedback background sync on open failed", {
          error: getErrorMessage(syncError),
        });
      }
    })();
    return () => {
      mountedRef.current = false;
    };
  }, [feedbackService, loadList]);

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
        setHighlightedUnreadIds((current) => {
          if (!current.has(ticketId)) return current;
          const next = new Set(current);
          next.delete(ticketId);
          return next;
        });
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
            highlightedUnreadIds={highlightedUnreadIds}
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
  highlightedUnreadIds,
  copiedTicketId,
  deletingTicketId,
  onCopyTicketId,
  onOpenExternal,
  onDeleteLocal,
}: {
  items: FeedbackTicketSummary[];
  selectedTicketId: string | null;
  highlightedUnreadIds: ReadonlySet<string>;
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
      <div className="hidden grid-cols-[6.5rem_minmax(0,1fr)_9.5rem] gap-3 border-b border-border px-3 py-2 text-ui-xs font-medium text-foreground-subtle md:grid">
        <span>{formatMessage({ id: "feedback.tickets.column.status" })}</span>
        <span>{formatMessage({ id: "feedback.tickets.column.description" })}</span>
        <span className="text-right">
          {formatMessage({ id: "feedback.tickets.column.actions" })}
        </span>
      </div>
      <ul className="divide-y divide-border">
        {items.map((item) => (
          <FeedbackTicketListItem
            key={item.id}
            item={item}
            selected={selectedTicketId === item.id}
            highlightedUnread={highlightedUnreadIds.has(item.id) || Boolean(item.unread)}
            copied={copiedTicketId === item.id}
            deleting={deletingTicketId === item.id}
            openExternalLabel={openExternalLabel}
            deleteLocalLabel={deleteLocalLabel}
            onCopyTicketId={onCopyTicketId}
            onOpenExternal={onOpenExternal}
            onDeleteLocal={onDeleteLocal}
          />
        ))}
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
