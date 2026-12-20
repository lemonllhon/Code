import type { DragEvent } from "react";
import { AlertTriangle, GripVertical, MoreHorizontal, SlidersHorizontal, X } from "lucide-react";
import type { OrchestrationTask, TaskOrchestration } from "@lcode/shared/lcode-protocol-v4";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { cn } from "@/shared/lib/utils.js";
import { extractTaskMentions, moveTask, removeTask } from "./orchestrationDraft.js";
import {
  type ComposerOrchestration,
  type OrchestrationTaskIssue,
  useDispatchLabels,
} from "./useComposerOrchestration.js";
import { OrchestrationModelPicker, OrchestrationRolePicker } from "./OrchestrationCardPickers.js";
import { OrchestrationStepAttachmentPicker } from "./OrchestrationAttachmentControls.js";

function issueFixAction(
  issue: OrchestrationTaskIssue,
  item: OrchestrationTask,
  control: ComposerOrchestration,
  t: ReturnType<typeof useDispatchLabels>,
): { label: string; apply: () => void } | null {
  if (issue === "missingModel") {
    return {
      label: t("fixClearModel"),
      apply: () =>
        control.updateTaskInline(item.id, (cur) => {
          const { selection: _sel, fallback: _fb, ...rest } = cur;
          return rest;
        }),
    };
  }
  if (issue === "missingFallback") {
    return {
      label: t("fixClearModel"),
      apply: () =>
        control.updateTaskInline(item.id, (cur) => {
          const { fallback: _fb, ...rest } = cur;
          return rest;
        }),
    };
  }
  if (issue === "missingRole") {
    return {
      label: t("fixClearRole"),
      apply: () =>
        control.updateTaskInline(item.id, (cur) => {
          const { role: _role, ...rest } = cur;
          return rest;
        }),
    };
  }
  if (issue === "workflowDisabled") {
    return {
      label: t("fixSwitchToAgent"),
      apply: () =>
        control.updateTaskInline(item.id, (cur) => ({
          id: cur.id,
          kind: "agent",
          task: cur.task,
        })),
    };
  }
  return null;
}

export function OrchestrationTaskCard({
  control,
  plan,
  item,
  stageIndex,
  issue,
  dragging,
  onDragStart,
  onDragEnd,
}: {
  control: ComposerOrchestration;
  plan: TaskOrchestration;
  item: OrchestrationTask;
  stageIndex: number;
  issue?: OrchestrationTaskIssue;
  dragging: boolean;
  onDragStart: (event: DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
}) {
  const t = useDispatchLabels();
  const stage = plan.stages[stageIndex] ?? [];
  const isEditing = control.editingTarget === item.id;
  // 空任务文本不弹刺眼红条：只在存在真实配置错误（角色/模型/工作流不可用）时提示修复。
  const configIssue = issue && issue !== "emptyTask" ? issue : undefined;
  const fix = configIssue ? issueFixAction(configIssue, item, control, t) : null;
  const hasAdvanced =
    item.kind === "agent" && (item.retries !== undefined || item.fallback !== undefined);
  const mentions = extractTaskMentions(item.task);
  const hasGoal = control.goalText.trim().length > 0;
  const executorLabel = control.executorLabelOf(item);
  const canJoin =
    stageIndex > 0 &&
    (item.kind !== "main" ||
      !plan.stages[stageIndex - 1]?.some((candidate) => candidate.kind === "main"));

  return (
    <div
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={() => control.selectTarget(item.id)}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          control.selectTarget(item.id);
        }
      }}
      data-testid="orchestration-row"
      data-task-id={item.id}
      data-orchestration-editing={isEditing ? "true" : undefined}
      className={cn(
        "group/card flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-xl border bg-background p-2 text-left transition-all",
        dragging && "opacity-50",
        configIssue
          ? "border-destructive/70 ring-1 ring-destructive/20"
          : isEditing
            ? "border-primary bg-surface ring-2 ring-primary/15"
            : "border-border/90 hover:border-border hover:bg-surface/60",
      )}
    >
      {/* 卡片顶栏：拖拽手柄 + 角色/模型胶囊 + 正在下方编辑标记 + 高级编辑/移除 */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
        <div
          className="flex min-w-0 flex-1 flex-wrap items-center gap-1"
          onClick={(event) => event.stopPropagation()}
        >
          <span
            className="cursor-grab text-foreground-subtlest hover:text-foreground-subtle active:cursor-grabbing"
            title={t("dragHandle")}
            aria-hidden="true"
          >
            <GripVertical className="size-3.5" />
          </span>
          <OrchestrationRolePicker
            control={control}
            item={item}
            index={stageIndex}
            hasOtherMain={stage.some(
              (candidate) => candidate.id !== item.id && candidate.kind === "main",
            )}
            issue={configIssue}
          />
          <OrchestrationModelPicker control={control} item={item} issue={configIssue} />
        </div>
        <div
          className="flex shrink-0 items-center gap-0.5"
          onClick={(event) => event.stopPropagation()}
        >
          {isEditing ? (
            <span
              data-testid="orchestration-card-editing-badge"
              className="mr-0.5 rounded-full bg-primary px-2 py-0.5 text-ui-xs font-medium text-primary-foreground"
            >
              {t("editingHereBadge")}
            </span>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            data-testid="orchestration-edit"
            aria-label={t("edit")}
            title={t("edit")}
            onClick={() => control.open(item, stageIndex)}
          >
            <SlidersHorizontal className="size-3.5" />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t("action")}
                title={t("action")}
              >
                <MoreHorizontal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {stageIndex > 0 ? (
                <DropdownMenuItem onSelect={() => control.change(moveTask(plan, item.id, "up"))}>
                  {t("up")}
                </DropdownMenuItem>
              ) : null}
              {stageIndex < plan.stages.length - 1 ? (
                <DropdownMenuItem onSelect={() => control.change(moveTask(plan, item.id, "down"))}>
                  {t("down")}
                </DropdownMenuItem>
              ) : null}
              {canJoin ? (
                <DropdownMenuItem onSelect={() => control.change(moveTask(plan, item.id, "join"))}>
                  {t("join")}
                </DropdownMenuItem>
              ) : null}
              {stage.length > 1 ? (
                <DropdownMenuItem onSelect={() => control.change(moveTask(plan, item.id, "split"))}>
                  {t("split")}
                </DropdownMenuItem>
              ) : null}
              {control.tasks.length < 24 ? (
                <DropdownMenuItem onSelect={() => control.addInlineTask(stageIndex + 1, false)}>
                  {t("insert")}
                </DropdownMenuItem>
              ) : null}
              {control.tasks.length < 24 ? (
                <DropdownMenuItem onSelect={() => control.addInlineTask(stageIndex, true)}>
                  {t("parallel")}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            data-testid="orchestration-remove"
            aria-label={t("remove")}
            title={t("remove")}
            onClick={() => control.change(removeTask(plan, item.id))}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>

      {/* 卡片正文：纯展示预览（绝不内嵌第二文本框），点击卡片直接由底部唯一富文本主输入框编辑 */}
      <div
        data-testid="orchestration-card-preview"
        className={cn(
          "line-clamp-2 break-words px-0.5 text-ui-sm leading-snug",
          item.task.trim() ? "text-foreground" : "italic text-foreground-subtle",
        )}
      >
        {item.task.trim()
          ? item.task
          : hasGoal
            ? t("inheritGoalHint", { executor: executorLabel })
            : t("clickToEditHint")}
      </div>

      {/* 步骤专属引用 / 已关联附件缩略图 + 快捷关联按钮 */}
      {mentions.length > 0 || control.attachments.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1 pt-0.5">
          <OrchestrationStepAttachmentPicker control={control} taskId={item.id} />
          {mentions.map((mention) => (
            <span
              key={mention}
              className="max-w-44 truncate rounded-md bg-muted/60 px-1.5 py-0.5 text-ui-xs text-foreground-subtle"
              title={mention}
            >
              {mention}
            </span>
          ))}
        </div>
      ) : null}

      {/* 高级项摘要角标 */}
      {hasAdvanced ? (
        <div className="flex flex-wrap items-center gap-1.5 text-ui-xs text-foreground-subtle">
          {item.retries !== undefined ? (
            <span>{t("advancedBadge", { retries: item.retries })}</span>
          ) : null}
          {item.fallback ? (
            <span>
              {item.retries !== undefined ? "· " : ""}
              {t("fallback")}
            </span>
          ) : null}
        </div>
      ) : null}

      {/* 仅对真实配置冲突渲染卡级告警与一键修复 */}
      {configIssue ? (
        <div
          data-testid="orchestration-row-error"
          onClick={(event) => event.stopPropagation()}
          className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg bg-destructive/10 px-2 py-1 text-ui-xs text-destructive"
        >
          <span className="flex min-w-0 items-center gap-1">
            <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{t(`issue.${configIssue}`)}</span>
          </span>
          {fix ? (
            <button
              type="button"
              data-testid="orchestration-row-fix"
              className="shrink-0 rounded bg-background/80 px-1.5 py-0.5 font-medium text-foreground underline-offset-2 hover:bg-background"
              onClick={fix.apply}
            >
              {fix.label}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
