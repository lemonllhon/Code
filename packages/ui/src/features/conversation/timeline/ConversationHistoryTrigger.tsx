import { ChevronRightIcon, TriangleAlertIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button.js";
import { CollapsibleTrigger } from "@/components/ui/collapsible.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { TID_CHAT_ASSISTANT_HISTORY_TRIGGER, testId as makeTestId } from "@lcode/shared";
import type { ConversationTurnWorkSegment } from "./conversationTurnWorkSegments.js";
import { formatConversationWorkDuration } from "./conversationWorkDuration.js";
import {
  shouldShowCollapsedWorkFailureWarning,
  type conversationWorkOverview,
} from "./conversationWorkOverview.js";

export function ConversationHistoryTrigger({
  label,
  overview,
  open,
  running,
  hideToolAction = false,
  testId,
  shared,
  momentPicker,
}: {
  label: string;
  overview: ReturnType<typeof conversationWorkOverview>;
  open: boolean;
  running: boolean;
  hideToolAction?: boolean;
  testId?: string;
  shared?: boolean;
  momentPicker?: ReactNode;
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
  // 此前仅发生无副作用的参数校验拒绝并已由后续调用自愈时，不在折叠工作头常驻黄色故障叹号；
  // 真实执行失败、非零具名退出码及最终步骤参数校验失败仍保持显眼告警，展开后保留全部原始记录。
  const failure = shouldShowCollapsedWorkFailureWarning(overview)
    ? currentFailed
      ? overview?.action
      : overview?.failure
    : undefined;
  const failureId = currentFailed
    ? overview.status === "inputRejected"
      ? "chat.history.toolInputRejected"
      : "chat.history.toolFailed"
    : overview?.failureInputRejected
      ? "chat.history.earlierToolInputRejected"
      : "chat.history.earlierToolFailed";
  const details = (exit || failure) && (
    <>
      {exit && <span>{exit}</span>}
      {failure && <span>{intl.formatMessage({ id: failureId }, { name: failure })}</span>}
    </>
  );
  return (
    <div
      data-conversation-history-header
      className="flex w-full min-w-0 items-center gap-2 border-b border-border/50 pb-2"
    >
      {/* 根因：无「时刻」按钮时折叠头约 30px，首次出现 28px 按钮或告警图标会撑高约 7px 牵动会话上下跳动。
          修复依据：标题行固定 min-h-7（与 Button size="default" 同高），挂载/卸载右侧控件零位移。 */}
      <div className="relative flex min-h-7 min-w-0 flex-1 items-center gap-1 pe-5">
        <CollapsibleTrigger asChild>
          <button
            type="button"
            data-testid={testId}
            data-conversation-share-history-trigger={shared || undefined}
            data-history-open={String(open)}
            className="group/history-message flex min-w-0 items-baseline gap-2 text-start text-ui-base text-chat-meta after:absolute after:inset-0 after:rounded-sm focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-input-border-focused"
          >
            <span className="shrink-0 font-medium text-chat-tool-target">{label}</span>
            {overview && !hideToolAction && (
              <span className="min-w-0 truncate">
                {currentFailed
                  ? overview.action
                  : intl.formatMessage({ id: actionId }, { name: overview.action })}
              </span>
            )}
            <ChevronRightIcon
              aria-hidden
              className={`absolute end-0 top-1/2 size-4 -translate-y-1/2 text-foreground-subtlest opacity-70 transition-transform ${open ? "rotate-90" : ""}`}
            />
          </button>
        </CollapsibleTrigger>
        {details && (
          <HistoryWarning label={intl.formatMessage({ id: "chat.history.hasWarning" })}>
            {details}
          </HistoryWarning>
        )}
      </div>
      {momentPicker}
    </div>
  );
}

function HistoryWarning({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  // 感叹号单独接收交互，点按详情与折叠工作记录互不影响。
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip open={open ? false : undefined}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={label}
              className="relative z-10"
            >
              <TriangleAlertIcon aria-hidden className="size-3.5 text-warning" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent
          side="bottom"
          align="start"
          sideOffset={4}
          className="flex-col items-start gap-0.5"
        >
          {children}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        aria-label={label}
        side="bottom"
        align="start"
        onOpenAutoFocus={(event) => event.preventDefault()}
        className="w-fit max-w-[min(20rem,var(--radix-popover-content-available-width))] gap-0.5 text-ui-sm [overflow-wrap:anywhere]"
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

export function AssistantHistoryStatus({
  segment,
  open,
  hideToolAction,
  momentPicker,
}: {
  segment: ConversationTurnWorkSegment;
  open: boolean;
  hideToolAction?: boolean;
  momentPicker: ReactNode;
}) {
  const { intl, locale } = useLCodeIntl();
  const durationLabel = formatConversationWorkDuration(
    segment.workStatus?.durationMs,
    intl,
    locale,
  );
  const label =
    segment.workStatus?.state === "interrupted"
      ? intl.formatMessage({ id: "chat.history.stopped" })
      : segment.workStatus?.state === "running"
        ? intl.formatMessage({ id: "chat.history.workingFor" }, { duration: durationLabel ?? "" })
        : durationLabel
          ? intl.formatMessage({ id: "chat.history.workedFor" }, { duration: durationLabel })
          : intl.formatMessage({ id: "chat.history.worked" });

  return (
    <ConversationHistoryTrigger
      label={label}
      open={open}
      overview={segment.overview}
      hideToolAction={hideToolAction}
      momentPicker={momentPicker}
      running={segment.workStatus?.state === "running"}
      testId={makeTestId(TID_CHAT_ASSISTANT_HISTORY_TRIGGER, segment.key)}
    />
  );
}
