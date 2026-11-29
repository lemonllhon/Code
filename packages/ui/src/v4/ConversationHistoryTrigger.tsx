import { ChevronRightIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";
import { CollapsibleTrigger } from "@/components/ui/collapsible.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import type { conversationWorkOverview } from "./conversationWorkOverview.js";

export function ConversationHistoryTrigger({
  label,
  overview,
  open,
  running,
  hideToolAction = false,
  testId,
  shared,
  momentPicker,
  showDiagnosticDetails = open,
}: {
  label: string;
  overview: ReturnType<typeof conversationWorkOverview>;
  open: boolean;
  running: boolean;
  hideToolAction?: boolean;
  testId?: string;
  shared?: boolean;
  momentPicker?: ReactNode;
  showDiagnosticDetails?: boolean;
}) {
  const { intl } = useLCodeIntl();
  const actionId =
    overview?.status === "deferred"
      ? "chat.history.toolDeferredForRules"
      : overview?.status === "cancelled"
        ? "chat.history.toolCancelled"
        : running && overview?.status === "pendingApproval"
          ? "chat.history.toolApproval"
          : running && (overview?.status === "running" || overview?.status === "inputStreaming")
            ? "chat.history.toolRunning"
            : "chat.history.toolUsed";
  const exit =
    overview?.reportedExit &&
    intl.formatMessage({ id: "chat.history.reportedExit" }, overview.reportedExit);
  const currentFailed = overview?.status === "error" || overview?.status === "inputRejected";
  const failure = currentFailed ? overview.action : overview?.failure;
  const failureId = currentFailed
    ? overview.status === "inputRejected"
      ? "chat.history.toolInputRejected"
      : "chat.history.toolFailed"
    : overview?.failureInputRejected
      ? "chat.history.earlierToolInputRejected"
      : "chat.history.earlierToolFailed";
  // 诊断独立于当前操作；同一按钮负责悬停、聚焦和触屏展开，流式更新不改变行高。
  const details = (exit || failure) && (
    <>
      {exit && <span>{exit}</span>}
      {failure && <span>{intl.formatMessage({ id: failureId }, { name: failure })}</span>}
    </>
  );
  return (
    <div className="flex w-full flex-col items-start gap-1 border-b border-border/50 pb-2">
      <div className="flex w-full min-w-0 items-center gap-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <CollapsibleTrigger asChild>
              <button
                type="button"
                data-testid={testId}
                data-conversation-share-history-trigger={shared || undefined}
                data-history-open={String(open)}
                className="group/history-message flex min-w-0 flex-1 items-baseline gap-2 text-start text-ui-base text-foreground-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
              >
                <span className="shrink-0">{label}</span>
                {overview && !hideToolAction && (
                  <span className="min-w-0 truncate">
                    {currentFailed
                      ? overview.action
                      : intl.formatMessage({ id: actionId }, { name: overview.action })}
                  </span>
                )}
                {details && (
                  <>
                    <TriangleAlertIcon
                      aria-hidden
                      className="size-3.5 shrink-0 self-center text-[var(--color-warning)]"
                    />
                    <span className="sr-only">
                      {intl.formatMessage({ id: "chat.history.hasWarning" })}
                    </span>
                  </>
                )}
                <ChevronRightIcon
                  aria-hidden
                  className={`ms-auto size-4 shrink-0 self-center text-foreground-subtlest opacity-70 transition-transform ${open ? "rotate-90" : ""}`}
                />
              </button>
            </CollapsibleTrigger>
          </TooltipTrigger>
          {details && !showDiagnosticDetails && (
            <TooltipContent
              side="bottom"
              align="start"
              sideOffset={4}
              className="flex-col items-start gap-0.5"
            >
              {details}
            </TooltipContent>
          )}
        </Tooltip>
        {momentPicker}
      </div>
      {details && showDiagnosticDetails && (
        <div className="flex max-w-full flex-col text-ui-sm text-foreground-subtle [overflow-wrap:anywhere]">
          {details}
        </div>
      )}
    </div>
  );
}
