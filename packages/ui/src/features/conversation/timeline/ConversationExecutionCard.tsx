import type { ReactNode } from "react";
import { CheckCircle2Icon, CircleIcon, Loader2Icon } from "lucide-react";
import type { LCodePlanStep } from "@lcode/shared";
import type {
  ReasoningRow,
  SessionActivitySummary,
  TimelineMarkerRow,
  ToolCallRow,
} from "@lcode/shared/lcode-protocol-v4";
import { cn } from "@/shared/lib/utils.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  ConversationLiveProcessRow,
  ConversationSessionActivityRow,
} from "./ConversationLiveProcessRow.js";
import type { ConversationRowRenderContext } from "./conversationRowContext.js";

/**
 * 主题自适应统一执行卡片：承载会话工作段的折叠态与展开态。
 *
 * - 折叠运行态：固定 1 行顶栏 + 固定 1 行实时进展栏（始终挂载，不裸露多行过程旁白）+ 可选稳定 Todo 清单，
 *   自然消除输出多/少导致的贴底页面上下抽动，同时无需高水位锁与 3 行滚屏裁切；
 * - 展开态：卡片下半部完整按序渲染全部阶段、无行数上限过程旁白、思考与工具卡片；
 * - 全量使用 DESIGN.md 语义色与 text-ui-* 刻度，原生适配全部 8 套明暗主题与桌面/手机视口。
 */
export function ConversationExecutionCard({
  state,
  open,
  reviewing,
  header,
  reviewPanel,
  liveRow,
  liveActivity,
  context,
  fallbackPhaseText,
  planSteps,
  expandedContent,
}: {
  state: "running" | "completed" | "interrupted";
  open: boolean;
  reviewing: boolean;
  header: ReactNode;
  reviewPanel?: ReactNode;
  liveRow?: ReasoningRow | ToolCallRow | TimelineMarkerRow;
  liveActivity?: SessionActivitySummary;
  context: ConversationRowRenderContext;
  fallbackPhaseText?: string;
  planSteps: readonly LCodePlanStep[];
  expandedContent?: ReactNode;
}) {
  const { intl } = useLCodeIntl();
  const running = state === "running";
  const showFoldedRunningBody = running && !open && !reviewing;
  const showSettledTodoSummary = !running && !open && !reviewing && planSteps.length > 0;
  let completedStepCount = 0;
  let unchecked: LCodePlanStep | undefined;
  if (showSettledTodoSummary) {
    for (const step of planSteps) {
      if (step.status === "completed") completedStepCount++;
      else unchecked ??= step;
    }
  }
  const liveFallbackLabel =
    fallbackPhaseText ?? intl.formatMessage({ id: "chat.history.card.updatingStatus" });
  const foldedLiveStatus = liveRow ? (
    <ConversationLiveProcessRow row={liveRow} context={context} />
  ) : liveActivity ? (
    <ConversationSessionActivityRow activity={liveActivity} />
  ) : null;

  return (
    <div
      data-testid="conversation-work-card"
      data-work-card-state={state}
      data-work-card-open={String(open)}
      // 根因：窗口失焦（blurred）全局暂停 .animate-spin / .animated-gradient-text 会冻结可见执行卡图标，造成“任务卡死”错觉。
      // 修复依据：仅运行态挂载活跃执行作用域豁免失焦暂停；完结/中断态移除，最小化隐藏（hidden）仍统一暂停。
      data-lcode-live-execution={running ? "true" : undefined}
      className={cn(
        "@container/work-card min-w-0 overflow-hidden rounded-xl border transition-colors",
        running
          ? "border-chat-tool-kind/30 bg-card/90"
          : state === "interrupted"
            ? "border-warning/35 bg-card/85"
            : "border-border/80 bg-card/70",
      )}
    >
      {header}

      {reviewing && reviewPanel ? (
        <div
          data-testid="conversation-selected-moment"
          className="border-t border-border/50 px-3 py-3 @sm/work-card:px-3.5"
        >
          {reviewPanel}
        </div>
      ) : null}

      {showFoldedRunningBody ? (
        <>
          <div
            data-testid="conversation-work-card-live-bar"
            className="flex min-h-9 min-w-0 items-center gap-2 border-t border-border/50 px-3 py-1.5 @sm/work-card:px-3.5"
          >
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-chat-tool-kind" />
            <div className="min-w-0 flex-1">
              {foldedLiveStatus ?? (
                <div
                  data-testid="conversation-work-card-phase-summary"
                  className="flex min-h-6 min-w-0 items-center text-ui-sm text-chat-meta"
                >
                  <span className="min-w-0 truncate">{liveFallbackLabel}</span>
                </div>
              )}
            </div>
          </div>
          {planSteps.length > 0 ? (
            <div
              data-testid="conversation-work-card-checklist"
              className="border-t border-border/50 bg-surface/35 px-3 py-2.5 @sm/work-card:px-3.5"
            >
              <ul className="flex min-w-0 flex-col gap-1.5">
                {planSteps.map((step) => (
                  <li
                    key={step.id}
                    data-plan-step-status={step.status}
                    className="flex min-h-5 min-w-0 items-center gap-2 text-ui-sm"
                  >
                    {step.status === "in_progress" ? (
                      <Loader2Icon
                        aria-hidden
                        className="size-3.5 shrink-0 animate-spin text-chat-tool-kind"
                      />
                    ) : step.status === "completed" ? (
                      <CheckCircle2Icon aria-hidden className="size-3.5 shrink-0 text-success" />
                    ) : (
                      <CircleIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-foreground-subtlest"
                      />
                    )}
                    <span
                      className={cn(
                        "min-w-0 truncate",
                        step.status === "in_progress"
                          ? "font-medium text-foreground"
                          : step.status === "completed"
                            ? "text-foreground-subtle line-through"
                            : "text-foreground-subtle",
                      )}
                    >
                      {step.title}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}

      {showSettledTodoSummary ? (
        <div
          data-testid="conversation-work-card-settled-todo-summary"
          className="flex min-h-8 min-w-0 items-center gap-2 border-t border-border/50 bg-surface/25 px-3 py-1.5 text-ui-sm @sm/work-card:px-3.5"
        >
          {unchecked ? (
            <CircleIcon aria-hidden className="size-3.5 shrink-0 text-foreground-subtle" />
          ) : (
            <CheckCircle2Icon aria-hidden className="size-3.5 shrink-0 text-success" />
          )}
          <span className="shrink-0 tabular-nums text-foreground-subtle">
            {intl.formatMessage(
              { id: "chat.executionCard.todoSummary" },
              { completed: String(completedStepCount), total: String(planSteps.length) },
            )}
          </span>
          {unchecked && (
            <span className="min-w-0 truncate text-chat-meta" title={unchecked.title}>
              {intl.formatMessage(
                { id: "chat.history.card.uncheckedTodo" },
                { title: unchecked.title },
              )}
            </span>
          )}
        </div>
      ) : null}

      {open && !reviewing && expandedContent ? (
        <div className="min-w-0">{expandedContent}</div>
      ) : null}

      {open && !reviewing && liveActivity ? (
        <div
          data-testid="conversation-work-card-live-bar"
          className="flex min-h-9 min-w-0 items-center gap-2 border-t border-border/50 px-3 py-1.5 @sm/work-card:px-3.5"
        >
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-chat-tool-kind" />
          <div className="min-w-0 flex-1">
            <ConversationSessionActivityRow activity={liveActivity} />
          </div>
        </div>
      ) : null}
    </div>
  );
}
