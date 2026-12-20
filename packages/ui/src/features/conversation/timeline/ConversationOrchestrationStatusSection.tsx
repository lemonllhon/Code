import { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  Waypoints,
} from "lucide-react";
import { cn } from "@/shared/lib/utils.js";
import { useDispatchLabels } from "@/features/composer/orchestration/useComposerOrchestration.js";
import type {
  OpenSubagentSideTabRequest,
  OpenWorkflowRunSideTabRequest,
} from "@/features/app-shell/model/workspaceSidePane.js";
import type {
  OrchestrationTaskLiveEntry,
  TurnOrchestrationProgress,
} from "./orchestrationProgressModel.js";

function CompactStatusPill({ status }: { status: OrchestrationTaskLiveEntry["status"] }) {
  const t = useDispatchLabels();
  const Icon =
    status === "done"
      ? CheckCircle2
      : status === "running"
        ? Loader2
        : status === "failed"
          ? AlertCircle
          : Clock;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-ui-xs",
        status === "done" && "bg-success/15 text-success",
        status === "running" && "bg-info/15 text-info",
        status === "failed" && "bg-destructive/15 text-destructive",
        (status === "waiting" || status === "cancelled") &&
          "bg-foreground/6 text-foreground-subtle",
      )}
    >
      <Icon className={cn("size-3", status === "running" && "animate-spin")} aria-hidden="true" />
      <span>{t(`status.${status}`)}</span>
    </span>
  );
}

export function ConversationOrchestrationStatusSection({
  progress,
  parentSessionId,
  rootSessionId,
  separated,
  orderClassName,
  onOpenSubagentSession,
  onOpenWorkflowRun,
}: {
  progress: TurnOrchestrationProgress;
  parentSessionId?: string;
  rootSessionId?: string;
  separated: boolean;
  orderClassName?: string;
  onOpenSubagentSession?: (request: OpenSubagentSideTabRequest) => void;
  onOpenWorkflowRun?: (request: OpenWorkflowRunSideTabRequest) => void;
}) {
  const t = useDispatchLabels();
  const isHot = progress.overallStatus === "running" || progress.overallStatus === "failed";
  // 修复原因：此前 useState(isHot) 只在挂载时取值，实时流中编排从 running 变为 done 时
  // 不会自动收起，切到新编排轮次也不会重置折叠态。
  // 修复依据：将手动折叠覆写绑定到 (turnId, overallStatus)，状态跃迁或换轮时自动回到 isHot
  // 默认策略（运行/失败展开、完成折叠），同状态内完整保留用户手动点击结果。
  const [expandedOverride, setExpandedOverride] = useState<{
    turnId: string;
    status: TurnOrchestrationProgress["overallStatus"];
    expanded: boolean;
  } | null>(null);
  const expanded =
    expandedOverride &&
    expandedOverride.turnId === progress.turnId &&
    expandedOverride.status === progress.overallStatus
      ? expandedOverride.expanded
      : isHot;

  const pct =
    progress.totalCount > 0 ? Math.round((progress.doneCount / progress.totalCount) * 100) : 0;
  const summaryText =
    progress.overallStatus === "done"
      ? t("progressAllDone", { count: progress.totalCount })
      : progress.overallStatus === "failed"
        ? t("progressBlocked", {
            current: progress.activeStageIndex + 1,
            total: progress.stages.length,
            failed: progress.failedCount,
          })
        : t("progressSummary", {
            current: progress.activeStageIndex + 1,
            total: progress.stages.length,
            done: progress.doneCount,
            count: progress.totalCount,
          });

  return (
    <section
      data-status-section="orchestration-progress"
      data-testid="status-panel-orchestration"
      className={cn(
        "min-w-0 flex-none space-y-1",
        separated && "border-t border-border pt-2",
        orderClassName,
      )}
    >
      <button
        type="button"
        aria-expanded={expanded}
        data-testid="status-panel-orchestration-toggle"
        onClick={() =>
          setExpandedOverride({
            turnId: progress.turnId,
            status: progress.overallStatus,
            expanded: !expanded,
          })
        }
        className="group flex h-7.5 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-ui-sm transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
      >
        <Waypoints
          className="size-3.5 shrink-0 text-foreground-subtle transition-colors group-hover:text-foreground"
          aria-hidden="true"
        />
        <span className="shrink-0 text-foreground">{t("statusSectionTitle")}</span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-right text-ui-xs tabular-nums",
            progress.overallStatus === "failed"
              ? "font-medium text-destructive"
              : progress.overallStatus === "running"
                ? "font-medium text-info"
                : progress.overallStatus === "done"
                  ? "font-medium text-success"
                  : "text-foreground-subtle",
          )}
        >
          {summaryText}
        </span>
        {expanded ? (
          <ChevronDown className="size-3 shrink-0 text-foreground-subtlest" aria-hidden="true" />
        ) : (
          <ChevronRight className="size-3 shrink-0 text-foreground-subtlest" aria-hidden="true" />
        )}
      </button>

      <div className="mx-2 h-1 overflow-hidden rounded-full bg-foreground/8">
        <div
          className={cn(
            "h-full transition-all duration-300",
            progress.overallStatus === "failed"
              ? "bg-destructive"
              : progress.overallStatus === "done"
                ? "bg-success"
                : "bg-primary",
          )}
          style={{ width: `${pct}%` }}
        />
      </div>

      {expanded ? (
        <div className="lcode-panel-scroll mx-1 max-h-48 space-y-1 overflow-y-auto rounded-lg border border-border/80 bg-popover-header/60 p-1.5 dark:bg-card/75">
          {progress.stages.map((stage, stageIndex) =>
            stage.map((entry) => {
              const label = entry.task.role ?? entry.task.workflow?.name ?? t(entry.task.kind);
              const subagent = entry.subagentRow;
              const canOpenSubagent = Boolean(
                parentSessionId && subagent?.childSessionId && onOpenSubagentSession,
              );
              const canOpenWorkflow = Boolean(
                parentSessionId &&
                entry.workflowSummary &&
                entry.workflowToolCallId &&
                onOpenWorkflowRun,
              );
              const clickable = canOpenSubagent || canOpenWorkflow;

              const handleOpen = () => {
                if (parentSessionId && subagent?.childSessionId && onOpenSubagentSession) {
                  onOpenSubagentSession({
                    childSessionId: subagent.childSessionId,
                    subagentType: subagent.subagentType,
                    title: entry.task.task || label,
                    parentSessionId,
                    rootSessionId: rootSessionId ?? parentSessionId,
                  });
                } else if (
                  parentSessionId &&
                  entry.workflowSummary &&
                  entry.workflowToolCallId &&
                  onOpenWorkflowRun
                ) {
                  onOpenWorkflowRun({
                    parentSessionId,
                    runId: entry.workflowSummary.runId,
                    toolCallId: entry.workflowToolCallId,
                    ...(entry.task.workflow?.name
                      ? { workflowName: entry.task.workflow.name }
                      : {}),
                  });
                }
              };

              return (
                <button
                  key={entry.task.id}
                  type="button"
                  disabled={!clickable}
                  onClick={clickable ? handleOpen : undefined}
                  className={cn(
                    "flex w-full min-w-0 items-center justify-between gap-2 rounded-md px-1.5 py-1 text-left text-ui-xs transition-colors",
                    clickable
                      ? "cursor-pointer hover:bg-hover"
                      : "cursor-default disabled:opacity-100",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate text-foreground">
                    <span className="mr-1 font-mono text-foreground-subtlest">
                      {stageIndex + 1}.
                    </span>
                    <span className="font-medium">{label}</span>
                    <span className="ml-1 text-foreground-subtle">{entry.task.task}</span>
                  </span>
                  <CompactStatusPill status={entry.status} />
                </button>
              );
            }),
          )}
        </div>
      ) : null}
    </section>
  );
}
