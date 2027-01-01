import {
  CheckCircle2Icon,
  ChevronRightIcon,
  CircleStopIcon,
  Clock3Icon,
  ListTodoIcon,
  Loader2Icon,
} from "lucide-react";
import { useRef, type ReactNode } from "react";
import { CollapsibleTrigger } from "@/components/ui/collapsible.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { TID_CHAT_ASSISTANT_HISTORY_TRIGGER, testId as makeTestId } from "@lcode/shared";
import type { ConversationExecutionCardSummary } from "./conversationExecutionCardModel.js";
import { useCardHeaderFit } from "./conversationCardHeaderFit.js";
import { ConversationHistoryWarning } from "./ConversationHistoryWarning.js";
import { deferredToolActionId } from "./toolCallPresentationStatus.js";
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
  interrupted = false,
  hasUncheckedTodos = false,
  hideToolAction = false,
  testId,
  shared,
  momentPicker,
  variant = "inline",
  summary,
  durationLabel,
}: {
  label: string;
  overview: ReturnType<typeof conversationWorkOverview>;
  open: boolean;
  running: boolean;
  interrupted?: boolean;
  hasUncheckedTodos?: boolean;
  hideToolAction?: boolean;
  testId?: string;
  shared?: boolean;
  momentPicker?: ReactNode;
  variant?: "inline" | "card";
  summary?: ConversationExecutionCardSummary;
  durationLabel?: string;
}) {
  const { intl } = useLCodeIntl();
  const isCard = variant === "card";
  const buttonRef = useRef<HTMLButtonElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const stepsRef = useRef<HTMLSpanElement>(null);
  const categoriesRef = useRef<HTMLSpanElement>(null);
  const durationRef = useRef<HTMLSpanElement>(null);
  const stepsText =
    isCard && summary && summary.totalSteps > 0
      ? summary.completedSteps < summary.totalSteps
        ? intl.formatMessage(
            { id: "chat.history.card.stepsProgress" },
            { completed: summary.completedSteps, total: summary.totalSteps },
          )
        : intl.formatMessage({ id: "chat.history.card.stepsTotal" }, { total: summary.totalSteps })
      : undefined;
  const durationPillText =
    isCard && durationLabel
      ? running
        ? intl.formatMessage({ id: "chat.history.card.duration" }, { duration: durationLabel })
        : durationLabel
      : undefined;
  const categoriesKey =
    summary?.categories.map((item) => `${item.key}:${item.count}`).join(",") ?? "";
  const headerFit = useCardHeaderFit({
    enabled: isCard,
    buttonRef,
    labelRef,
    stepsRef,
    categoriesRef,
    durationRef,
    layoutKey: `${label}|${stepsText ?? ""}|${categoriesKey}|${durationPillText ?? ""}`,
  });
  const actionId =
    overview?.status === "deferred"
      ? deferredToolActionId(overview.nonExecutionReason)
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

  if (isCard) {
    const hideCompletedMultiStepAction =
      !running &&
      !interrupted &&
      !currentFailed &&
      !details &&
      overview?.status === "success" &&
      (summary?.totalSteps ?? 0) > 1;
    const showToolAction = Boolean(overview && !hideToolAction && !hideCompletedMultiStepAction);
    const hasCategories = Boolean(summary && summary.categories.length > 0);
    const hasMiddleMeta = Boolean(stepsText || hasCategories || showToolAction);
    const hideAllMiddleMeta =
      headerFit.hideTitle ||
      ((!stepsText || headerFit.hideSteps) &&
        (!hasCategories || headerFit.hideCategories) &&
        !showToolAction);

    return (
      <div
        data-conversation-history-header
        className={cn(
          "flex w-full min-w-0 items-center gap-1.5",
          (details || momentPicker) && "pr-2.5",
        )}
      >
        <CollapsibleTrigger asChild>
          <button
            ref={buttonRef}
            type="button"
            title={headerFit.hideTitle ? label : undefined}
            data-testid={testId}
            data-conversation-share-history-trigger={shared || undefined}
            data-history-open={String(open)}
            className="group/history-message relative flex min-h-10 min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-xl px-3 py-2 text-start text-ui-base text-chat-meta transition-colors hover:bg-surface-hover/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-input-border-focused @sm/work-card:px-3.5"
          >
            {running ? (
              <Loader2Icon
                aria-hidden
                className="size-4 shrink-0 animate-spin text-chat-tool-kind"
              />
            ) : interrupted ? (
              <CircleStopIcon aria-hidden className="size-4 shrink-0 text-warning" />
            ) : hasUncheckedTodos ? (
              <ListTodoIcon aria-hidden className="size-4 shrink-0 text-chat-meta" />
            ) : (
              <CheckCircle2Icon aria-hidden className="size-4 shrink-0 text-success" />
            )}
            {/* 根因：窄窗/移动端把「正在执行任务」截断成「正在…」体验割裂，且旧版 shrink-0 胶囊溢出覆盖 ⚠️ 与时刻。
                修复依据：标题放不下时以 sr-only 视觉隐藏（仅留状态图标），同时保留首个 > span 与可访问名称。 */}
            <span
              ref={labelRef}
              data-work-card-title-hidden={headerFit.hideTitle ? "true" : undefined}
              className={cn(
                "whitespace-nowrap font-medium text-chat-tool-target",
                headerFit.hideTitle ? "sr-only" : "shrink-0",
              )}
            >
              {label}
            </span>
            {hasMiddleMeta && (
              <div
                className={cn(
                  "hidden min-w-0 flex-[0_999_auto] items-center gap-1.5 overflow-hidden @lg/work-card:flex",
                  hideAllMiddleMeta && "pointer-events-none invisible absolute",
                )}
              >
                {stepsText && (
                  <span
                    ref={stepsRef}
                    aria-hidden={headerFit.hideSteps || undefined}
                    data-testid="conversation-work-card-steps"
                    className={cn(
                      "inline-flex shrink-0 items-center whitespace-nowrap rounded-md border border-border/60 bg-surface/85 px-1.5 py-0.5 text-ui-xs tabular-nums text-chat-meta",
                      headerFit.hideSteps && "pointer-events-none invisible absolute",
                    )}
                  >
                    {stepsText}
                  </span>
                )}
                {hasCategories && (
                  <span
                    ref={categoriesRef}
                    aria-hidden={headerFit.hideCategories || undefined}
                    className={cn(
                      "hidden shrink-0 flex-nowrap items-center gap-1.5 @2xl/work-card:inline-flex",
                      headerFit.hideCategories && "pointer-events-none invisible absolute",
                    )}
                  >
                    {summary?.categories.map((category) => (
                      <span
                        key={category.key}
                        data-testid={`conversation-work-card-category-${category.key}`}
                        className="inline-flex shrink-0 items-center whitespace-nowrap rounded-md border border-border/50 bg-surface/70 px-1.5 py-0.5 text-ui-xs tabular-nums text-chat-meta"
                      >
                        {intl.formatMessage(
                          { id: `chat.history.card.category.${category.key}` },
                          { count: category.count },
                        )}
                      </span>
                    ))}
                  </span>
                )}
                {showToolAction && overview && (
                  <span className="min-w-0 truncate text-ui-caption text-chat-meta">
                    {currentFailed
                      ? overview.action
                      : intl.formatMessage({ id: actionId }, { name: overview.action })}
                  </span>
                )}
              </div>
            )}
            {durationPillText && (
              <span
                ref={durationRef}
                data-testid="conversation-work-card-duration"
                data-work-card-duration-hidden={headerFit.hideDuration ? "true" : undefined}
                className={cn(
                  "ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-ui-xs font-medium tabular-nums",
                  headerFit.hideDuration && "sr-only",
                  running
                    ? "border-chat-tool-kind/25 bg-chat-tool-kind/10 text-chat-tool-kind"
                    : "border-border/60 bg-surface/80 text-chat-meta",
                )}
              >
                <Clock3Icon aria-hidden className="size-3 shrink-0" />
                <span>{durationPillText}</span>
              </span>
            )}
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-4 shrink-0 text-foreground-subtlest opacity-70 transition-transform",
                (!durationPillText || headerFit.hideDuration) && "ml-auto",
                open && "rotate-90",
              )}
            />
          </button>
        </CollapsibleTrigger>
        {/* 根因：此前把 momentPicker 包进无定宽的 shrink-0 容器，导致其 max-w-[55%] 按右侧固有宽度结算，
            把「时刻」按钮压成「时」。修复依据：作为全宽顶栏 flex 直接子项渲染，与 inline 模式保持一致。 */}
        {details && (
          <div className="shrink-0">
            <ConversationHistoryWarning
              label={intl.formatMessage({ id: "chat.history.hasWarning" })}
            >
              {details}
            </ConversationHistoryWarning>
          </div>
        )}
        {momentPicker}
      </div>
    );
  }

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
          <ConversationHistoryWarning label={intl.formatMessage({ id: "chat.history.hasWarning" })}>
            {details}
          </ConversationHistoryWarning>
        )}
      </div>
      {momentPicker}
    </div>
  );
}

export function AssistantHistoryStatus({
  segment,
  open,
  hideToolAction,
  momentPicker,
  variant = "card",
  summary,
}: {
  segment: ConversationTurnWorkSegment;
  open: boolean;
  hideToolAction?: boolean;
  momentPicker: ReactNode;
  variant?: "inline" | "card";
  summary?: ConversationExecutionCardSummary;
}) {
  const { intl, locale } = useLCodeIntl();
  const durationLabel = formatConversationWorkDuration(
    segment.workStatus?.durationMs,
    intl,
    locale,
  );
  const running = segment.workStatus?.state === "running";
  const interrupted = segment.workStatus?.state === "interrupted";
  const hasStructuredSteps = Boolean(
    summary && (summary.totalSteps > 0 || summary.planSteps.length > 0),
  );
  // 回合结束只说明模型停止执行。未勾选的待办沿用已提交状态，不能宣称任务全部完成。
  const hasUncheckedTodos =
    !running && !interrupted && summary?.planSteps.some((step) => step.status !== "completed");

  const label =
    variant === "card"
      ? interrupted
        ? intl.formatMessage({ id: "chat.history.card.stoppedTitle" })
        : running
          ? hasStructuredSteps
            ? intl.formatMessage({ id: "chat.history.card.runningTitle" })
            : intl.formatMessage({ id: "chat.history.workingFor" }, { duration: "" }).trim()
          : hasStructuredSteps
            ? intl.formatMessage({
                id: hasUncheckedTodos
                  ? "chat.history.card.endedTitle"
                  : "chat.history.card.completedTitle",
              })
            : intl.formatMessage({ id: "chat.history.worked" })
      : interrupted
        ? intl.formatMessage({ id: "chat.history.stopped" })
        : running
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
      running={running}
      interrupted={interrupted}
      hasUncheckedTodos={hasUncheckedTodos}
      variant={variant}
      summary={summary}
      durationLabel={durationLabel ?? undefined}
      testId={makeTestId(TID_CHAT_ASSISTANT_HISTORY_TRIGGER, segment.key)}
    />
  );
}
