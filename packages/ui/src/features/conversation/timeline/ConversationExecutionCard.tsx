import type { ReactNode } from "react";
import {
  CheckCircle2Icon,
  ChevronRightIcon,
  CircleDotIcon,
  CircleIcon,
  Loader2Icon,
} from "lucide-react";
import type { LCodePlanStep } from "@lcode/shared";
import type {
  ReasoningRow,
  SessionActivitySummary,
  TimelineMarkerRow,
  ToolCallRow,
} from "@lcode/shared/lcode-protocol-v4";
import { cn } from "@/shared/lib/utils.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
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
  // 收尾后原先只剩静态计数，用户无法核对具体条目。清单单独折叠，不跟随工具历史开关。
  const showSettledTodoSummary = !running && !reviewing && planSteps.length > 0;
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
          {planSteps.length > 0 ? <ExecutionChecklist steps={planSteps} running /> : null}
        </>
      ) : null}

      {showSettledTodoSummary ? (
        <Collapsible className="border-t border-border/50 bg-surface/25">
          <CollapsibleTrigger
            data-testid="conversation-work-card-settled-todo-summary"
            className="group/todos flex min-h-8 w-full min-w-0 items-center gap-2 px-3 py-1.5 text-start text-ui-sm transition-colors hover:bg-surface-hover/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-input-border-focused pointer-coarse:min-h-11 @sm/work-card:px-3.5"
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
            <span className="ms-auto flex shrink-0 items-center gap-1 text-chat-meta">
              <span className="group-data-[state=open]/todos:hidden">
                {intl.formatMessage({ id: "chat.executionCard.showTodos" })}
              </span>
              <span className="hidden group-data-[state=open]/todos:inline">
                {intl.formatMessage({ id: "chat.executionCard.hideTodos" })}
              </span>
              <ChevronRightIcon
                aria-hidden
                className="size-3.5 transition-transform group-data-[state=open]/todos:rotate-90"
              />
            </span>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ExecutionChecklist steps={planSteps} running={false} />
          </CollapsibleContent>
        </Collapsible>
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

const stepIndicators = {
  completed: {
    Icon: CheckCircle2Icon,
    label: "chat.executionCard.todoDone",
    color: "text-success",
  },
  pending: {
    Icon: CircleIcon,
    label: "chat.executionCard.todoPending",
    color: "text-foreground-subtlest",
  },
  in_progress: {
    Icon: Loader2Icon,
    label: "chat.executionCard.todoActive",
    color: "animate-spin text-chat-tool-kind",
  },
  unfinished: {
    Icon: CircleDotIcon,
    label: "chat.executionCard.todoUnfinished",
    color: "text-chat-tool-kind",
  },
} as const;

function ExecutionChecklist({
  steps,
  running,
}: {
  steps: readonly LCodePlanStep[];
  running: boolean;
}) {
  const { intl } = useLCodeIntl();
  return (
    <div
      data-testid="conversation-work-card-checklist"
      className="border-t border-border/50 bg-surface/35 px-3 py-2.5 @sm/work-card:px-3.5"
    >
      <ul className="flex min-w-0 flex-col gap-1.5">
        {steps.map((step) => {
          const current = step.status === "in_progress";
          // 清单保留写入时的状态，结束后用静态标记，不能让旧记录看起来还在运行。
          const { Icon, label, color } =
            stepIndicators[current && !running ? "unfinished" : step.status];
          const status = intl.formatMessage({ id: label });
          return (
            <li
              key={step.id}
              data-plan-step-status={step.status}
              className={cn(
                "flex min-h-5 min-w-0 gap-2 text-ui-sm",
                running ? "items-center" : "items-start leading-5",
              )}
            >
              <span
                role="img"
                aria-label={status}
                title={status}
                className="flex h-5 shrink-0 items-center"
              >
                <Icon aria-hidden className={cn("size-3.5", color)} />
              </span>
              <span
                className={cn(
                  "min-w-0",
                  running ? "truncate" : "whitespace-pre-wrap [overflow-wrap:anywhere]",
                  current ? "font-medium text-foreground" : "text-foreground-subtle",
                  running && step.status === "completed" && "line-through",
                )}
              >
                {step.title}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
