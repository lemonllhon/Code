import { ArrowRight, Check, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/shared/lib/utils.js";
import { type ComposerOrchestration, useDispatchLabels } from "./useComposerOrchestration.js";

/**
 * 底部唯一主输入框正上方的目标聚焦条：仅在编辑具体某一步骤时出现，
 * 明确提示当前输入的文字、@引用与贴图归属该步骤，并提供快捷切换下一项/返回总需求。
 */
export function OrchestrationFocusBar({ control }: { control: ComposerOrchestration }) {
  const t = useDispatchLabels();
  const active = control.activeTargetInfo;
  if (!control.enabled || !active) return null;

  return (
    <div
      data-testid="orchestration-focus-bar"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 bg-muted/45 px-2.5 py-1.5 text-ui-xs"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        <span className="size-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />
        <span className="text-foreground-subtle">{t("focusBarPrefix")}</span>
        <span className="truncate font-medium text-foreground">
          {t("stage", { index: active.stageIndex + 1 })} · {active.executorLabel}
        </span>
        <span className="hidden truncate text-foreground-subtlest @md/composer:inline">
          ({active.modelLabel}) — {t("focusBarHint")}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {control.tasks.length > 1 ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="orchestration-focus-next"
            className="h-6 gap-1 rounded-md px-2 text-ui-xs"
            onClick={control.selectNextTarget}
          >
            <span>{t("nextStepTarget")}</span>
            <ArrowRight className="size-3" aria-hidden="true" />
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          data-testid="orchestration-focus-done"
          className="h-6 gap-1 rounded-md px-2 text-ui-xs"
          onClick={() => control.selectTarget("goal")}
        >
          <Check className="size-3" aria-hidden="true" />
          <span>{t("backToGoal")}</span>
        </Button>
      </div>
    </div>
  );
}

/** 0 步空态引导与一键骨架模板。 */
export function OrchestrationEmptyGuide({ control }: { control: ComposerOrchestration }) {
  const t = useDispatchLabels();
  return (
    <div className="space-y-2 rounded-xl border border-border/80 bg-surface/60 p-2.5">
      <div className="flex items-start gap-2">
        <Sparkles className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 space-y-0.5">
          <p className="text-ui-sm font-medium text-foreground">{t("emptyBannerTitle")}</p>
          <p className="text-ui-xs text-foreground-subtle">{t("emptyBannerDesc")}</p>
        </div>
      </div>
      {control.presets.length > 0 ? (
        <div className="space-y-1">
          <div className="text-ui-xs font-medium text-foreground-subtle">{t("preset.heading")}</div>
          <div className="grid grid-cols-1 gap-1.5 @md/composer:grid-cols-3">
            {control.presets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                data-testid={`orchestration-preset-${preset.id}`}
                className="flex min-w-0 cursor-pointer flex-col gap-0.5 rounded-lg border border-border/80 bg-background px-2.5 py-1.5 text-left transition-colors hover:border-border hover:bg-hover"
                onClick={() => control.applyPreset(preset)}
              >
                <span className="truncate text-ui-xs font-medium text-foreground">
                  {preset.title}
                </span>
                <span className="line-clamp-2 text-ui-xs text-foreground-subtle">
                  {preset.description}
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** 有步骤时置顶显示的「本轮总需求 · 共享上下文」条，点击即可把唯一主输入框切回编辑总需求。 */
export function OrchestrationGoalBar({ control }: { control: ComposerOrchestration }) {
  const t = useDispatchLabels();
  const sharedAttachmentCount = control.attachments.filter(
    (att) => !control.attachmentScopes[att.id]?.length,
  ).length;
  const editingGoal = control.editingTarget === "goal";
  const goalText = control.goalText.trim();

  return (
    <button
      type="button"
      data-testid="orchestration-goal-bar"
      data-orchestration-editing={editingGoal ? "true" : undefined}
      onClick={() => control.selectTarget("goal")}
      className={cn(
        "flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left transition-all",
        editingGoal
          ? "border-primary bg-surface ring-2 ring-primary/15"
          : "border-dashed border-border hover:border-border hover:bg-surface/60",
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-ui-xs font-medium text-foreground">
          {t("goalBarLabel")}
        </span>
        <span
          className={cn(
            "min-w-0 truncate text-ui-xs",
            goalText ? "text-foreground" : "text-foreground-subtle",
          )}
        >
          {goalText
            ? sharedAttachmentCount > 0
              ? `${goalText} · ${t("goalBarSharedAttachments", { count: sharedAttachmentCount })}`
              : goalText
            : sharedAttachmentCount > 0
              ? t("goalBarAttachmentsOnly", { count: sharedAttachmentCount })
              : t("goalBarEmpty")}
        </span>
      </div>
      {editingGoal ? (
        <span className="shrink-0 rounded-full bg-primary px-2 py-0.5 text-ui-xs font-medium text-primary-foreground">
          {t("editingHereBadge")}
        </span>
      ) : null}
    </button>
  );
}
