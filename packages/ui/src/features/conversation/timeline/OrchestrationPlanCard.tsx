import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Play, Sparkles, Waypoints } from "lucide-react";
import type { TaskOrchestration } from "@lcode/shared/lcode-protocol-v4";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { buildPlanChoicesFromView } from "@/features/settings/model-plans/planModelHelpers.js";
import { useDispatchLabels } from "@/features/composer/orchestration/useComposerOrchestration.js";
import type { ConversationRowRenderContext } from "./conversationRowContext.js";
import {
  formatReadableOrchestrationModel,
  OrchestrationLiveJumpButton,
  OrchestrationStatusBadge,
} from "./OrchestrationPlanParts.js";

export function OrchestrationPlanCard({
  context,
  plan,
  proposal,
}: {
  context: ConversationRowRenderContext;
  plan: TaskOrchestration;
  proposal?: boolean;
}) {
  const t = useDispatchLabels();
  const { intl } = useLCodeIntl();
  const progress = !proposal ? context.turnOrchestrationProgress : undefined;
  const isHot = progress?.overallStatus === "running" || progress?.overallStatus === "failed";
  const [expanded, setExpanded] = useState(() => Boolean(proposal || isHot));
  const [replace, setReplace] = useState<TaskOrchestration>();
  const [imported, setImported] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [executeFailed, setExecuteFailed] = useState(false);

  const choices = useMemo(
    () =>
      context.modelSelectionView
        ? buildPlanChoicesFromView(
            context.modelSelectionView,
            intl.formatMessage({ id: "settings.modelProvider.apiKey" }),
          )
        : [],
    [context.modelSelectionView, intl],
  );

  const count = plan.stages.flat().length;
  if (!count) return <div className="text-ui-sm text-chat-meta">{t("emptyTitle")}</div>;

  function load(next: TaskOrchestration, overwrite = false) {
    const ok = context.onImportAssignments?.(next, overwrite);
    setImported(!!ok);
    setReplace(ok ? undefined : next);
  }

  async function executeNow() {
    if (!context.onExecuteAssignments || executing) return;
    setExecuting(true);
    setExecuteFailed(false);
    try {
      const ok = await context.onExecuteAssignments(plan);
      if (!ok) setExecuteFailed(true);
    } catch {
      setExecuteFailed(true);
    } finally {
      setExecuting(false);
    }
  }

  const progressPct =
    progress && progress.totalCount > 0
      ? Math.round((progress.doneCount / progress.totalCount) * 100)
      : 0;
  const headerPillText = proposal
    ? t("proposalMeta", { stages: plan.stages.length, count })
    : progress
      ? progress.overallStatus === "done"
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
            })
      : t("count", { count });

  return (
    <div
      data-testid={proposal ? "orchestration-proposal-card" : "orchestration-plan-card"}
      className="my-2 w-full min-w-0 overflow-hidden rounded-xl border border-border bg-card text-ui-sm"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full cursor-pointer flex-wrap items-center justify-between gap-2 bg-popover-header/70 px-3 py-2 text-left transition-colors hover:bg-hover"
      >
        <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
          {proposal ? (
            <Sparkles className="size-3.5 shrink-0 text-foreground-subtle" aria-hidden="true" />
          ) : (
            <Waypoints className="size-3.5 shrink-0 text-foreground-subtle" aria-hidden="true" />
          )}
          <span className="truncate">{proposal ? t("proposalTitle") : t("progressTitle")}</span>
          <span
            className={cn(
              "rounded-full px-2 py-0.5 text-ui-xs font-medium",
              progress?.overallStatus === "done"
                ? "bg-success/15 text-success"
                : progress?.overallStatus === "failed"
                  ? "bg-destructive/15 text-destructive"
                  : progress?.overallStatus === "running"
                    ? "bg-info/15 text-info"
                    : "bg-foreground/8 text-foreground-subtle",
            )}
          >
            {headerPillText}
          </span>
        </div>
        {expanded ? (
          <ChevronDown className="size-3.5 shrink-0 text-foreground-subtlest" aria-hidden="true" />
        ) : (
          <ChevronRight className="size-3.5 shrink-0 text-foreground-subtlest" aria-hidden="true" />
        )}
      </button>

      {progress ? (
        <div className="h-0.5 w-full bg-foreground/8">
          <div
            className={cn(
              "h-full transition-all duration-300",
              progress.overallStatus === "failed"
                ? "bg-destructive"
                : progress.overallStatus === "done"
                  ? "bg-success"
                  : "bg-primary",
            )}
            style={{ width: `${progressPct}%` }}
          />
        </div>
      ) : null}

      {expanded ? (
        <div className="space-y-2 p-2.5">
          {plan.stages.map((stage, index) => (
            <div
              key={stage[0]!.id}
              className="min-w-0 rounded-lg border border-border/75 bg-surface/45 p-2"
            >
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-ui-xs text-foreground-subtle">
                <div className="inline-flex items-center gap-1.5 font-medium">
                  <span>{plan.mode === "auto" ? t("auto") : t("stage", { index: index + 1 })}</span>
                  {stage.length > 1 ? (
                    <span className="rounded-full bg-info/15 px-1.5 py-0.2 text-ui-xs text-info">
                      {t("parallelCount", { count: stage.length })}
                    </span>
                  ) : null}
                </div>
                {index > 0 && plan.mode === "steps" && context.onImportAssignments ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-6 px-1.5 text-ui-xs"
                    data-testid={"continue-" + stage[0]!.id}
                    onClick={() => load({ ...plan, stages: plan.stages.slice(index) })}
                  >
                    {t("fromHere")}
                  </Button>
                ) : null}
              </div>

              <div
                className={cn(
                  "min-w-0 gap-1.5",
                  stage.length > 1 ? "grid grid-cols-1 sm:grid-cols-2" : "space-y-1.5",
                )}
              >
                {stage.map((item) => {
                  const selection = item.selection ?? item.workflow?.selection;
                  const entry = progress?.byTaskId.get(item.id);
                  const modelText = formatReadableOrchestrationModel(selection, choices, intl);
                  const actorText = item.role ?? item.workflow?.name ?? t(item.kind);
                  return (
                    <div
                      key={item.id}
                      className={cn(
                        "min-w-0 rounded-lg border bg-card px-2.5 py-2 text-ui-xs",
                        entry?.status === "failed"
                          ? "border-destructive/65"
                          : entry?.status === "running"
                            ? "border-info/65"
                            : "border-border/75",
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="min-w-0 font-medium text-foreground [overflow-wrap:anywhere]">
                          {[actorText, modelText].filter(Boolean).join(" · ")}
                        </span>
                        {entry ? <OrchestrationStatusBadge status={entry.status} /> : null}
                      </div>
                      <div className="mt-1 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
                        {item.task}
                      </div>
                      {item.retries !== undefined ? (
                        <div className="mt-0.5 text-chat-meta">
                          {t("retries")} · {item.retries}
                        </div>
                      ) : null}
                      {item.fallback ? (
                        <div className="mt-0.5 text-chat-meta">
                          {t("fallback")} ·{" "}
                          {formatReadableOrchestrationModel(item.fallback, choices, intl)}
                        </div>
                      ) : null}
                      {item.workflow?.actors?.map((actor) => (
                        <div key={actor.name} className="mt-0.5 text-chat-meta">
                          {actor.name} ·{" "}
                          {formatReadableOrchestrationModel(actor.selection, choices, intl)}
                        </div>
                      ))}
                      {item.workflow?.args ? (
                        <div className="mt-0.5 font-mono text-chat-meta [overflow-wrap:anywhere]">
                          {t("workflowArgs")} · {JSON.stringify(item.workflow.args)}
                        </div>
                      ) : null}
                      {entry &&
                      (entry.summaryText || entry.subagentRow || entry.workflowSummary) ? (
                        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1.5 border-t border-border/60 pt-1 text-chat-meta">
                          <span className="min-w-0 flex-1 truncate">{entry.summaryText ?? ""}</span>
                          <OrchestrationLiveJumpButton entry={entry} context={context} />
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          {executeFailed ? (
            <p role="alert" className="text-ui-xs text-destructive">
              {t("executeFailed")}
            </p>
          ) : null}

          {context.onImportAssignments || (proposal && context.onExecuteAssignments) ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2">
              <span role="status" className="text-ui-xs text-foreground-subtle">
                {imported ? t("drafted") : proposal ? t("proposalHint") : ""}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {replace ? (
                  <>
                    <Button type="button" size="sm" onClick={() => load(replace, true)}>
                      {t("replacePlan")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setReplace(undefined)}
                    >
                      {t("cancel")}
                    </Button>
                  </>
                ) : (
                  <>
                    {context.onImportAssignments ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="import-assignments"
                        onClick={() => load(plan)}
                      >
                        {t(proposal ? "importProposal" : "reusePlan")}
                      </Button>
                    ) : null}
                    {proposal && context.onExecuteAssignments ? (
                      <Button
                        type="button"
                        size="sm"
                        disabled={executing}
                        data-testid="execute-assignments"
                        onClick={() => void executeNow()}
                      >
                        <Play className="size-3" aria-hidden="true" />
                        <span>{t(executing ? "executingNow" : "executeNow")}</span>
                      </Button>
                    ) : null}
                  </>
                )}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
