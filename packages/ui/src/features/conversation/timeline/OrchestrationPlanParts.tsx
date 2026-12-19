import { AlertCircle, CheckCircle2, Clock, ExternalLink, Loader2 } from "lucide-react";
import type { ModelSelection } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import {
  formatPlanSelectionDisplay,
  type PlanChoice,
} from "@/features/settings/model-plans/planModelHelpers.js";
import { useDispatchLabels } from "@/features/composer/orchestration/useComposerOrchestration.js";
import type { ConversationRowRenderContext } from "./conversationRowContext.js";
import type {
  OrchestrationTaskLiveEntry,
  OrchestrationTaskLiveStatus,
} from "./orchestrationProgressModel.js";

export function formatReadableOrchestrationModel(
  selection: ModelSelection | undefined,
  choices: PlanChoice[],
  intl: ReturnType<typeof useLCodeIntl>["intl"],
): string {
  if (!selection) return "";
  if (choices.length > 0) {
    const display = formatPlanSelectionDisplay(selection, choices, intl);
    if (display.available) return `${display.providerLabel} / ${display.summary}`;
  }
  return [
    selection.providerId,
    selection.modelId,
    selection.options?.reasoningLevel,
    selection.options?.speed,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function OrchestrationStatusBadge({ status }: { status: OrchestrationTaskLiveStatus }) {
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
      data-testid={`orchestration-task-status-${status}`}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-ui-xs font-medium",
        status === "done" && "bg-success/15 text-success",
        status === "running" && "bg-info/15 text-info",
        status === "failed" && "bg-destructive/15 text-destructive",
        (status === "waiting" || status === "cancelled") &&
          "bg-foreground/8 text-foreground-subtle",
      )}
    >
      <Icon
        className={cn("size-3 shrink-0", status === "running" && "animate-spin")}
        aria-hidden="true"
      />
      <span>{t(`status.${status}`)}</span>
    </span>
  );
}

export function OrchestrationLiveJumpButton({
  entry,
  context,
}: {
  entry: OrchestrationTaskLiveEntry;
  context: ConversationRowRenderContext;
}) {
  const t = useDispatchLabels();
  const subagent = entry.subagentRow;
  const parentSessionId = context.sessionId ?? undefined;
  if (parentSessionId && subagent?.childSessionId && context.onOpenSubagentSession) {
    return (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="h-6 gap-1 px-1.5 text-ui-xs"
        onClick={() =>
          context.onOpenSubagentSession?.({
            childSessionId: subagent.childSessionId!,
            subagentType: subagent.subagentType,
            title: entry.task.task || entry.task.role || subagent.subagentType,
            parentSessionId,
            rootSessionId: context.rootSessionId ?? parentSessionId,
          })
        }
      >
        <ExternalLink className="size-3" aria-hidden="true" />
        <span>{t("openSubagent")}</span>
      </Button>
    );
  }
  if (
    parentSessionId &&
    entry.workflowSummary &&
    entry.workflowToolCallId &&
    context.onOpenWorkflowRun
  ) {
    return (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="h-6 gap-1 px-1.5 text-ui-xs"
        onClick={() =>
          context.onOpenWorkflowRun?.({
            parentSessionId,
            runId: entry.workflowSummary!.runId,
            toolCallId: entry.workflowToolCallId!,
            ...(entry.task.workflow?.name ? { workflowName: entry.task.workflow.name } : {}),
          })
        }
      >
        <ExternalLink className="size-3" aria-hidden="true" />
        <span>{t("workflow")}</span>
      </Button>
    );
  }
  return null;
}
