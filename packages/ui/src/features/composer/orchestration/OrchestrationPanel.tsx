import { useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  GitBranch,
  ListTree,
  Plus,
  Sparkles,
  Workflow,
  X,
} from "lucide-react";
import type { TaskOrchestration } from "@lcode/shared/lcode-protocol-v4";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { type ComposerOrchestration, useDispatchLabels } from "./useComposerOrchestration.js";
import { OrchestrationTaskCard } from "./OrchestrationTaskCard.js";
import { TaskEditor } from "./TaskEditor.js";

export function orchestrationToggleOption(label: string, enabled: boolean) {
  return {
    id: "orchestration",
    label,
    description: "",
    content: (
      <>
        <ListTree className="size-4 shrink-0" />
        <span data-testid="orchestration-toggle" className="truncate text-ui-base font-medium">
          {label}
        </span>
        {enabled ? <Check className="ml-auto size-4" /> : null}
      </>
    ),
  };
}

export function OrchestrationPanel({
  control,
  disabled,
}: {
  control: ComposerOrchestration;
  disabled: boolean;
}) {
  const t = useDispatchLabels();
  const { intl } = useLCodeIntl();
  const [focusedTaskId, setFocusedTaskId] = useState<string | null>(null);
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

  const handleQuickAdd = (stage?: number, parallel = false) => {
    const id = control.addInlineTask(stage, parallel);
    if (id) setFocusedTaskId(id);
  };

  const modelLoadFailed =
    control.scope.modelSelectionState.status === "error" && control.scope.modelSelectionReload;

  return (
    <fieldset
      disabled={disabled}
      className="min-w-0 space-y-1.5 border-b border-border pb-2"
      data-testid="orchestration-panel"
    >
      {/* 面板顶栏：折叠、模式切换、发后退出、清空、退出编排 */}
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
            <ListTree className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{count ? t("count", { count }) : t("emptyTitle")}</span>
            {collapsed ? (
              <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronUp className="size-3.5 shrink-0" aria-hidden="true" />
            )}
          </Button>
          {!collapsed && count > 0 ? (
            <div
              className="inline-flex rounded-lg border border-border/75 bg-surface/50 p-0.5"
              role="group"
              aria-label={t("togglePlan")}
            >
              {modes.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={mode === plan.mode}
                  onClick={() => change({ ...plan, mode })}
                  className={cn(
                    "cursor-pointer rounded-md px-2 py-0.5 text-ui-xs font-medium transition-colors",
                    mode === plan.mode
                      ? "bg-popover text-foreground shadow-2xs"
                      : "text-foreground-subtle hover:text-foreground",
                  )}
                >
                  {t(mode)}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1">
          <label
            title={t("autoExitHint")}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-foreground/6 px-1.5 py-0.5 text-ui-xs text-foreground-subtle select-none"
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
              onClick={control.clearPlan}
              className="h-6 rounded-md px-1.5 text-ui-xs text-foreground-subtle"
            >
              {t("clear")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="orchestration-exit"
            aria-label={t("disable")}
            title={t("disable")}
            onClick={control.disable}
            className="h-6 gap-0.5 rounded-md px-1.5 text-ui-xs text-foreground-subtle hover:text-foreground"
          >
            <span>{t("exit")}</span>
            <X className="size-3" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {modelLoadFailed ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={control.scope.modelSelectionReload}
          className="h-6 px-1.5 text-ui-xs text-warning"
          data-testid="orchestration-model-reload"
        >
          {intl.formatMessage({ id: "chat.toolbar.model.loadFailedRetry" })}
        </Button>
      ) : null}

      {!control.valid && control.taskIssues.size === 0 ? (
        <p role="alert" className="px-1 text-ui-xs text-warning">
          {t("unavailable")}
        </p>
      ) : null}

      {collapsed ? null : (
        <div className="lcode-panel-scroll max-h-[min(36dvh,20rem)] min-w-0 space-y-2 overflow-y-auto overscroll-contain pr-0.5">
          {count === 0 ? (
            <div className="space-y-2 px-0.5">
              <div className="flex items-start gap-2 rounded-lg border border-border/75 bg-surface/55 px-2.5 py-2 text-ui-xs">
                <Sparkles className="mt-0.5 size-3.5 shrink-0 text-foreground-subtle" />
                <div className="min-w-0 space-y-0.5">
                  <div className="font-medium text-foreground">{t("emptyBannerTitle")}</div>
                  <p className="text-foreground-subtle">{t("emptyBannerDesc")}</p>
                </div>
              </div>
              <div className="space-y-1">
                <div className="px-1 text-ui-xs font-medium text-foreground-subtlest">
                  {t("preset.heading")}
                </div>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                  {control.presets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      data-testid={`orchestration-preset-${preset.id}`}
                      onClick={() => control.applyPreset(preset)}
                      className="min-w-0 cursor-pointer rounded-lg border border-border/80 bg-surface/50 px-2.5 py-2 text-left transition-colors hover:border-border-hover hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
                    >
                      <div className="truncate text-ui-xs font-medium text-foreground">
                        {preset.title}
                      </div>
                      <div className="mt-0.5 line-clamp-2 text-ui-xs text-foreground-subtle">
                        {preset.description}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              {plan.stages.map((stage, index) => {
                const isLaneDrop =
                  dragTarget?.stageIndex === index && dragTarget.placement === "parallel";
                const isInsertBefore =
                  dragTarget?.stageIndex === index && dragTarget.placement === "before";
                return (
                  <div key={stage[0]!.id} className="min-w-0 space-y-1">
                    {index > 0 ? (
                      <div
                        onDragOver={(event) => {
                          if (!draggingId) return;
                          event.preventDefault();
                          setDragTarget({ stageIndex: index, placement: "before" });
                        }}
                        onDragLeave={() => setDragTarget(null)}
                        onDrop={(event) => {
                          event.preventDefault();
                          if (draggingId) control.moveTaskTo(draggingId, index, "before");
                          setDraggingId(null);
                          setDragTarget(null);
                        }}
                        className={cn(
                          "flex items-center justify-center gap-2 rounded py-0.5 text-ui-xs text-foreground-subtlest transition-colors",
                          isInsertBefore && "bg-primary/15 text-foreground",
                        )}
                      >
                        <span className="h-px w-8 bg-border/80" aria-hidden="true" />
                        <span>{plan.mode === "steps" ? t("stageConnector") : "·"}</span>
                        <span className="h-px w-8 bg-border/80" aria-hidden="true" />
                      </div>
                    ) : null}

                    <div
                      data-testid="orchestration-stage"
                      data-stage-index={index}
                      onDragOver={(event) => {
                        if (!draggingId) return;
                        event.preventDefault();
                        setDragTarget({ stageIndex: index, placement: "parallel" });
                      }}
                      onDragLeave={() => setDragTarget(null)}
                      onDrop={(event) => {
                        event.preventDefault();
                        if (draggingId) control.moveTaskTo(draggingId, index, "parallel");
                        setDraggingId(null);
                        setDragTarget(null);
                      }}
                      className={cn(
                        "min-w-0 rounded-xl border p-1.5 transition-colors",
                        isLaneDrop
                          ? "border-primary bg-primary/10"
                          : "border-border/75 bg-popover-header/55 dark:bg-surface/45",
                      )}
                    >
                      <div className="mb-1 flex flex-wrap items-center justify-between gap-1 px-1 text-ui-xs text-foreground-subtle">
                        <div className="inline-flex items-center gap-1.5">
                          <span className="inline-flex size-4 items-center justify-center rounded-full bg-foreground/10 font-mono text-ui-xs font-semibold text-foreground">
                            {index + 1}
                          </span>
                          <span className="font-medium">
                            {plan.mode === "auto" ? t("auto") : t("stage", { index: index + 1 })}
                          </span>
                          {stage.length > 1 ? (
                            <span className="rounded-full bg-info/15 px-1.5 py-0.2 text-ui-xs text-info">
                              {t("parallelCount", { count: stage.length })}
                            </span>
                          ) : null}
                        </div>
                        <Button
                          type="button"
                          disabled={full}
                          size="sm"
                          className="h-6 gap-1 rounded-md px-1.5 text-ui-xs"
                          variant="ghost"
                          data-testid="orchestration-parallel"
                          onClick={() => handleQuickAdd(index, true)}
                        >
                          <GitBranch className="size-3" aria-hidden="true" />
                          <span>{t("parallel")}</span>
                        </Button>
                      </div>

                      <div
                        className={cn(
                          "min-w-0 gap-1.5",
                          stage.length > 1 ? "grid grid-cols-1 sm:grid-cols-2" : "space-y-1.5",
                        )}
                      >
                        {stage.map((item) => (
                          <OrchestrationTaskCard
                            key={item.id}
                            control={control}
                            plan={plan}
                            item={item}
                            index={index}
                            issue={control.taskIssues.get(item.id)}
                            autoFocus={focusedTaskId === item.id}
                            onDragStart={() => setDraggingId(item.id)}
                            onDragEnd={() => {
                              setDraggingId(null);
                              setDragTarget(null);
                            }}
                            onQuickNextStep={() => handleQuickAdd(index + 1, false)}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* 底部添加动作栏 */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
            <div className="flex flex-wrap items-center gap-1">
              <Button
                type="button"
                disabled={full}
                variant="outline"
                size="sm"
                className="h-7 gap-1 rounded-lg px-2 text-ui-xs"
                data-testid="orchestration-add"
                onClick={() => handleQuickAdd(plan.stages.length, false)}
              >
                <Plus className="size-3.5" aria-hidden="true" />
                <span>{count ? t("nextStep") : t("add")}</span>
              </Button>
              {workflows ? (
                <Button
                  type="button"
                  disabled={full}
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 rounded-lg px-2 text-ui-xs"
                  data-testid="orchestration-workflow"
                  onClick={() => open({ kind: "workflow" }, plan.stages.length, false, !count)}
                >
                  <Workflow className="size-3.5" aria-hidden="true" />
                  <span>{t(count ? "byWorkflow" : "entire")}</span>
                </Button>
              ) : null}
              {full ? <span className="text-ui-xs text-foreground-subtle">{t("full")}</span> : null}
            </div>
            {count > 1 ? (
              <span className="hidden text-ui-xs text-foreground-subtlest sm:inline">
                {t("dragHint")}
              </span>
            ) : null}
          </div>
        </div>
      )}
      {editor ? <TaskEditor key={editor.item.id} control={control} editor={editor} /> : null}
    </fieldset>
  );
}
