import { useState } from "react";
import { ChevronDown, ChevronUp, GitBranch, Plus, Waypoints, Workflow, X } from "lucide-react";
import type { TaskOrchestration } from "@lcode/shared/lcode-protocol-v4";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { type ComposerOrchestration, useDispatchLabels } from "./useComposerOrchestration.js";
import { OrchestrationEmptyGuide, OrchestrationGoalBar } from "./OrchestrationFocusBar.js";
import { OrchestrationTaskCard } from "./OrchestrationTaskCard.js";
import { TaskEditor } from "./TaskEditor.js";

export function OrchestrationPanel({
  control,
  disabled,
}: {
  control: ComposerOrchestration;
  disabled: boolean;
}) {
  const t = useDispatchLabels();
  const { intl } = useLCodeIntl();
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragTarget, setDragTarget] = useState<{
    stageIndex: number;
    placement: "parallel" | "before";
  } | null>(null);
  const { tasks, plan, collapsed, open, change, workflows, editor } = control;
  if (!plan) return null;

  const count = tasks.length;
  const full = count >= 24;
  const action = collapsed ? t("expand") : t("collapse");
  const onlyWorkflow = tasks.length === 1 && tasks[0]?.kind === "workflow";
  const modes: TaskOrchestration["mode"][] = onlyWorkflow
    ? ["steps", "auto", "workflow"]
    : ["steps", "auto"];

  const modelLoadFailed =
    control.scope.modelSelectionState.status === "error" && control.scope.modelSelectionReload;

  return (
    <fieldset
      disabled={disabled}
      className="min-w-0 space-y-1.5 border-b border-border pb-2"
      data-testid="orchestration-panel"
    >
      {/* 面板顶栏：折叠、有步骤时才展示执行模式切换、发后退出、清空、退出编排 */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-w-0 shrink gap-1 truncate rounded-lg px-1.5 text-ui-sm font-medium"
            onClick={control.collapse}
            aria-label={action}
            aria-expanded={!collapsed}
            data-testid="orchestration-collapse"
          >
            <Waypoints className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{count ? t("count", { count }) : t("emptyTitle")}</span>
            {collapsed ? (
              <ChevronDown className="size-3.5 shrink-0" />
            ) : (
              <ChevronUp className="size-3.5 shrink-0" />
            )}
          </Button>
          {count > 0 ? (
            <div
              role="group"
              aria-label={t("togglePlan")}
              className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5"
            >
              {modes.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  data-testid={`orchestration-mode-${mode}`}
                  aria-pressed={plan.mode === mode}
                  className={cn(
                    "cursor-pointer rounded-md px-2 py-0.5 text-ui-xs transition-colors",
                    plan.mode === mode
                      ? "bg-background font-medium text-foreground shadow-xs"
                      : "text-foreground-subtle hover:text-foreground",
                  )}
                  onClick={() => change({ ...plan, mode })}
                >
                  {t(mode === "workflow" ? "entire" : mode)}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <label
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-ui-xs text-foreground-subtle hover:bg-hover hover:text-foreground"
            title={t("autoExitHint")}
          >
            <input
              type="checkbox"
              data-testid="orchestration-auto-exit"
              checked={control.autoExit}
              onChange={(event) => control.setAutoExit(event.target.checked)}
              className="size-3 accent-primary"
            />
            <span>{t("autoExit")}</span>
          </label>
          {count > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="orchestration-clear"
              className="h-6 px-1.5 text-ui-xs text-foreground-subtle hover:text-foreground"
              onClick={control.clearPlan}
            >
              {t("clear")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="orchestration-exit"
            className="h-6 gap-0.5 px-1.5 text-ui-xs text-foreground-subtle hover:text-foreground"
            onClick={control.disable}
          >
            <span>{t("exit")}</span>
            <X className="size-3" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {!collapsed ? (
        <div className="space-y-2">
          {modelLoadFailed ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-ui-xs">
              <span>{intl.formatMessage({ id: "chat.toolbar.modelLoadFailed" })}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 px-2 text-ui-xs"
                data-testid="orchestration-model-reload"
                onClick={control.scope.modelSelectionReload}
              >
                {t("refresh")}
              </Button>
            </div>
          ) : null}

          {count === 0 ? (
            <OrchestrationEmptyGuide control={control} />
          ) : (
            <>
              <OrchestrationGoalBar control={control} />

              {/* 步骤泳道：纯展示 + 点击切换底部唯一主输入框目标 */}
              <div className="lcode-panel-scroll max-h-[38vh] space-y-1.5 overflow-y-auto pr-0.5">
                {plan.stages.map((stage, stageIndex) => {
                  const isParallelTarget =
                    dragTarget?.stageIndex === stageIndex && dragTarget.placement === "parallel";
                  const isBeforeTarget =
                    dragTarget?.stageIndex === stageIndex && dragTarget.placement === "before";

                  return (
                    <div key={`stage-${stageIndex}`} className="space-y-1.5">
                      {stageIndex > 0 ? (
                        <div
                          onDragOver={(event) => {
                            if (!draggingId) return;
                            event.preventDefault();
                            setDragTarget({ stageIndex, placement: "before" });
                          }}
                          onDragLeave={() => setDragTarget(null)}
                          onDrop={(event) => {
                            event.preventDefault();
                            const sourceId = event.dataTransfer.getData("text/plain") || draggingId;
                            if (sourceId) control.moveTaskTo(sourceId, stageIndex, "before");
                            setDraggingId(null);
                            setDragTarget(null);
                          }}
                          className={cn(
                            "flex items-center gap-2 rounded py-0.5 text-ui-xs text-foreground-subtlest transition-colors",
                            isBeforeTarget && "bg-primary/10 text-primary",
                          )}
                        >
                          <span className="h-px flex-1 bg-border/70" />
                          <span>{plan.mode === "steps" ? t("stageConnector") : t("auto")}</span>
                          <span className="h-px flex-1 bg-border/70" />
                        </div>
                      ) : null}

                      <div
                        data-testid={`orchestration-stage-${stageIndex}`}
                        onDragOver={(event) => {
                          if (!draggingId) return;
                          event.preventDefault();
                          setDragTarget({ stageIndex, placement: "parallel" });
                        }}
                        onDragLeave={(event) => {
                          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                            setDragTarget(null);
                          }
                        }}
                        onDrop={(event) => {
                          event.preventDefault();
                          const sourceId = event.dataTransfer.getData("text/plain") || draggingId;
                          if (sourceId) control.moveTaskTo(sourceId, stageIndex, "parallel");
                          setDraggingId(null);
                          setDragTarget(null);
                        }}
                        className={cn(
                          "space-y-1.5 rounded-xl border border-border/80 bg-surface/50 p-2 transition-colors",
                          isParallelTarget && "border-primary bg-primary/5 ring-1 ring-primary/20",
                        )}
                      >
                        <div className="flex items-center justify-between gap-2 text-ui-xs">
                          <div className="flex items-center gap-1.5">
                            <span className="inline-flex size-4.5 items-center justify-center rounded-full bg-muted font-mono text-ui-xs font-semibold text-foreground">
                              {stageIndex + 1}
                            </span>
                            <span className="font-medium text-foreground-subtle">
                              {plan.mode === "steps"
                                ? t("stage", { index: stageIndex + 1 })
                                : t("autoStageTitle", { index: stageIndex + 1 })}
                            </span>
                            {stage.length > 1 ? (
                              <span className="rounded-full bg-muted/80 px-1.5 py-0.2 text-ui-xs text-foreground-subtle">
                                {t("parallelCount", { count: stage.length })}
                              </span>
                            ) : null}
                          </div>
                          {!full ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              data-testid="orchestration-parallel"
                              className="h-6 gap-1 px-1.5 text-ui-xs text-foreground-subtle hover:text-foreground"
                              onClick={() => control.addInlineTask(stageIndex, true)}
                            >
                              <GitBranch className="size-3" aria-hidden="true" />
                              <span>{t("parallel")}</span>
                            </Button>
                          ) : null}
                        </div>

                        <div
                          className={cn(
                            "grid gap-1.5",
                            stage.length > 1
                              ? "grid-cols-1 @md/composer:grid-cols-2"
                              : "grid-cols-1",
                          )}
                        >
                          {stage.map((item) => (
                            <OrchestrationTaskCard
                              key={item.id}
                              control={control}
                              plan={plan}
                              item={item}
                              stageIndex={stageIndex}
                              issue={control.taskIssues.get(item.id)}
                              dragging={draggingId === item.id}
                              onDragStart={(event) => {
                                setDraggingId(item.id);
                                event.dataTransfer.effectAllowed = "move";
                                event.dataTransfer.setData("text/plain", item.id);
                              }}
                              onDragEnd={() => {
                                setDraggingId(null);
                                setDragTarget(null);
                              }}
                            />
                          ))}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {/* 底部快速操作区 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {!full ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="orchestration-add-step"
                  className="h-7 gap-1 rounded-lg px-2.5 text-ui-xs"
                  onClick={() => control.addInlineTask(plan.stages.length, false)}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  <span>{count ? t("nextStep") : t("add")}</span>
                </Button>
              ) : null}
              {!full && workflows ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid="orchestration-workflow"
                  className="h-7 gap-1 rounded-lg px-2 text-ui-xs text-foreground-subtle hover:text-foreground"
                  onClick={() =>
                    open({ kind: "workflow", workflow: {} }, plan.stages.length, false, count === 0)
                  }
                >
                  <Workflow className="size-3.5" aria-hidden="true" />
                  <span>{t("byWorkflow")}</span>
                </Button>
              ) : null}
            </div>
            {full ? (
              <span className="text-ui-xs text-foreground-subtle">{t("full")}</span>
            ) : count > 1 ? (
              <span className="hidden text-ui-xs text-foreground-subtlest @md/composer:inline">
                {t("dragHint")}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {editor ? <TaskEditor control={control} editor={editor} /> : null}
    </fieldset>
  );
}
