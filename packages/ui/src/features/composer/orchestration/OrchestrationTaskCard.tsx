import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Ellipsis,
  GitBranch,
  GripVertical,
  Layers,
  Plus,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import type { OrchestrationTask, TaskOrchestration } from "@lcode/shared/lcode-protocol-v4";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { cn } from "@/shared/lib/utils.js";
import { moveTask, removeTask } from "./orchestrationDraft.js";
import { OrchestrationModelPicker, OrchestrationRolePicker } from "./OrchestrationCardPickers.js";
import {
  type ComposerOrchestration,
  type OrchestrationTaskIssue,
  useDispatchLabels,
} from "./useComposerOrchestration.js";

export function OrchestrationTaskCard({
  control,
  plan,
  item,
  index,
  issue,
  autoFocus,
  onDragStart,
  onDragEnd,
  onQuickNextStep,
}: {
  control: ComposerOrchestration;
  plan: TaskOrchestration;
  item: OrchestrationTask;
  index: number;
  issue?: OrchestrationTaskIssue;
  autoFocus?: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onQuickNextStep: () => void;
}) {
  const t = useDispatchLabels();
  const { change, open, updateTaskInline } = control;

  const stage = plan.stages[index] ?? [];
  const hasOtherMain = stage.some((other) => other.kind === "main" && other.id !== item.id);
  const prior = plan.stages[index - 1];
  const canJoin = !!prior && !(item.kind === "main" && prior.some((prev) => prev.kind === "main"));

  const metaBadges = [
    item.retries ? t("advancedBadge", { retries: item.retries }) : null,
    item.fallback ? t("fallback") : null,
    item.workflow?.args && Object.keys(item.workflow.args).length > 0
      ? t("workflowArgsCount", { count: Object.keys(item.workflow.args).length })
      : null,
  ].filter(Boolean);

  const handleQuickFix = () => {
    if (!issue) return;
    if (issue === "missingRole") {
      updateTaskInline(item.id, (current) => ({ ...current, role: undefined }));
    } else if (issue === "workflowDisabled") {
      updateTaskInline(item.id, (current) => ({
        id: current.id,
        kind: "agent",
        task: current.task,
      }));
    } else if (issue === "missingModel") {
      updateTaskInline(item.id, (current) => ({
        ...current,
        selection: undefined,
        fallback: undefined,
      }));
    } else if (issue === "missingFallback") {
      updateTaskInline(item.id, (current) => ({ ...current, fallback: undefined }));
    } else if (issue === "missingWorkflowModel") {
      updateTaskInline(item.id, (current) => ({
        ...current,
        workflow: current.workflow
          ? { ...current.workflow, selection: undefined, actors: undefined }
          : undefined,
      }));
    }
  };

  const quickFixLabel =
    issue === "missingRole"
      ? t("fixClearRole")
      : issue === "workflowDisabled"
        ? t("fixSwitchToAgent")
        : issue && issue !== "emptyTask"
          ? t("fixClearModel")
          : null;

  return (
    <div
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      data-testid="orchestration-row"
      data-task-id={item.id}
      className={cn(
        "group min-w-0 rounded-lg border bg-card px-2 py-1.5 transition-colors",
        issue && issue !== "emptyTask"
          ? "border-destructive/65"
          : "border-border/80 hover:border-border-hover",
      )}
    >
      <div className="flex min-w-0 items-center justify-between gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <span
            aria-label={t("dragHandle")}
            title={t("dragHandle")}
            className="cursor-grab text-foreground-subtlest active:cursor-grabbing"
          >
            <GripVertical className="size-3.5" aria-hidden="true" />
          </span>
          <OrchestrationRolePicker
            control={control}
            item={item}
            index={index}
            hasOtherMain={hasOtherMain}
            issue={issue}
          />
          <OrchestrationModelPicker control={control} item={item} issue={issue} />
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            data-testid="orchestration-edit"
            aria-label={t("edit")}
            title={t("edit")}
            onClick={() => open(item, index)}
          >
            <Settings2 className="size-3.5" aria-hidden="true" />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="icon-sm" variant="ghost" aria-label={t("action")}>
                <Ellipsis className="size-3.5" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => open(item, index)}>{t("edit")}</DropdownMenuItem>
              <DropdownMenuItem
                disabled={control.tasks.length >= 24}
                onSelect={() => open({ kind: "agent" }, index + 1)}
              >
                <Plus />
                {t("insert")}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!index}
                onSelect={() => change(moveTask(plan, item.id, "up"))}
              >
                <ArrowUp />
                {t("up")}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={index === plan.stages.length - 1}
                onSelect={() => change(moveTask(plan, item.id, "down"))}
              >
                <ArrowDown />
                {t("down")}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!canJoin}
                onSelect={() => change(moveTask(plan, item.id, "join"))}
              >
                <GitBranch />
                {t("join")}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={stage.length < 2}
                onSelect={() => change(moveTask(plan, item.id, "split"))}
              >
                <Layers />
                {t("split")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => change(removeTask(plan, item.id))}>
                <Trash2 />
                {t("remove")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            data-testid="orchestration-remove"
            aria-label={t("remove")}
            title={t("remove")}
            onClick={() => change(removeTask(plan, item.id))}
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <input
        type="text"
        autoFocus={autoFocus}
        maxLength={6000}
        value={item.task}
        data-testid="orchestration-inline-task"
        aria-label={t("task")}
        placeholder={t("inlinePlaceholder")}
        onChange={(event) =>
          updateTaskInline(item.id, (current) => ({ ...current, task: event.target.value }))
        }
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing && item.task.trim()) {
            event.preventDefault();
            onQuickNextStep();
          }
        }}
        className="mt-1 w-full rounded-md border border-transparent bg-transparent px-1 py-0.5 text-ui-sm text-foreground placeholder:text-foreground-subtlest hover:bg-hover focus:border-input-border-focused focus:bg-popover focus:outline-none"
      />

      {issue ? (
        <div
          role="alert"
          data-testid="orchestration-row-error"
          className="mt-1 flex flex-wrap items-center justify-between gap-1.5 rounded-md bg-destructive/10 px-2 py-1 text-ui-xs text-destructive"
        >
          <span className="inline-flex min-w-0 items-center gap-1">
            <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{t(`issue.${issue}`)}</span>
          </span>
          {quickFixLabel ? (
            <button
              type="button"
              data-testid="orchestration-row-fix"
              onClick={handleQuickFix}
              className="shrink-0 cursor-pointer rounded border border-destructive/40 bg-popover px-1.5 py-0.5 text-ui-xs font-medium text-foreground hover:bg-hover"
            >
              {quickFixLabel}
            </button>
          ) : null}
        </div>
      ) : metaBadges.length > 0 ? (
        <div className="mt-0.5 truncate px-1 text-ui-xs text-foreground-subtlest">
          {metaBadges.join(" · ")}
        </div>
      ) : null}
    </div>
  );
}
