import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Ellipsis,
  GitBranch,
  Layers,
  ListTree,
  Plus,
  Trash2,
  Workflow,
} from "lucide-react";
import type { OrchestrationTask, TaskOrchestration } from "@lcode/shared/lcode-protocol-v4";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { formatPlanSelectionDisplay } from "@/features/settings/model-plans/planModelHelpers.js";
import { type ComposerOrchestration, useDispatchLabels } from "./useComposerOrchestration.js";
import { moveTask, removeTask } from "./orchestrationDraft.js";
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
  const { tasks, plan, collapsed, open, change, workflows, editor } = control;
  if (!plan) return null;
  const count = tasks.length;
  const full = count >= 24;
  const action = collapsed ? t("expand") : t("collapse");
  const onlyWorkflow = tasks.length === 1 && tasks[0]?.kind === "workflow";
  const modes: TaskOrchestration["mode"][] = onlyWorkflow
    ? ["steps", "auto", "workflow"]
    : ["steps", "auto"];
  const hint = !count
    ? "generated"
    : plan.mode === "workflow"
      ? "workflowAllHint"
      : plan.mode === "steps"
        ? "stepHint"
        : "smartHint";
  return (
    <fieldset
      disabled={disabled}
      className="min-w-0 space-y-1 border-b border-border pb-1"
      data-testid="orchestration-panel"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
        <Button
          type="button"
          variant="ghost"
          className="min-w-0 shrink gap-1 truncate rounded-lg px-1 text-ui-sm font-medium"
          onClick={control.collapse}
          aria-label={action}
          aria-expanded={!collapsed}
          data-testid="orchestration-collapse"
        >
          <ListTree />
          <span className="truncate">{count ? t("count", { count }) : t("emptyTitle")}</span>
          {collapsed ? <ChevronDown /> : <ChevronUp />}
        </Button>
        {!collapsed && count > 0 ? (
          <div className="flex flex-wrap gap-1" role="group" aria-label={t("togglePlan")}>
            {modes.map((mode) => (
              <Button
                key={mode}
                type="button"
                variant={mode === plan.mode ? "secondary" : "ghost"}
                size="sm"
                className="rounded-lg text-ui-sm"
                aria-pressed={mode === plan.mode}
                onClick={() => change({ ...plan, mode })}
              >
                {t(mode)}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
      {!control.valid ? (
        <p role="alert" className="text-ui-sm text-warning">
          {t("unavailable")}
        </p>
      ) : null}
      {collapsed ? null : (
        <div className="max-h-[min(30dvh,16rem)] min-w-0 space-y-1 overflow-y-auto overscroll-contain">
          <p className="px-1 text-ui-sm text-foreground-subtle">{t(hint)}</p>
          {plan.stages.map((stage, index) => (
            <div key={stage[0]!.id} className="min-w-0 rounded-xl bg-surface p-1">
              <div className="flex flex-wrap items-center justify-between gap-1 pl-1 text-ui-sm text-foreground-subtle">
                <span>{t("stage", { index: index + 1 })}</span>
                <Button
                  type="button"
                  disabled={full}
                  size="sm"
                  className="rounded-lg text-ui-sm"
                  variant="ghost"
                  data-testid="orchestration-parallel"
                  onClick={() => open({ kind: "agent" }, index, true)}
                >
                  <GitBranch />
                  {t("parallel")}
                </Button>
              </div>
              {stage.map((item) => (
                <TaskRow key={item.id} control={control} plan={plan} item={item} index={index} />
              ))}
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-1">
            <Button
              type="button"
              disabled={full}
              variant="ghost"
              className="rounded-lg text-ui-sm"
              data-testid="orchestration-add"
              onClick={() => open({ kind: "agent" })}
            >
              <Plus />
              {t("add")}
            </Button>
            {workflows ? (
              <Button
                type="button"
                disabled={full}
                variant="ghost"
                className="rounded-lg text-ui-sm"
                data-testid="orchestration-workflow"
                onClick={() => open({ kind: "workflow" }, plan.stages.length, false, !count)}
              >
                <Workflow />
                {t(count ? "byWorkflow" : "entire")}
              </Button>
            ) : null}
            {full ? <span className="text-ui-sm text-foreground-subtle">{t("full")}</span> : null}
          </div>
        </div>
      )}
      {editor ? <TaskEditor key={editor.item.id} control={control} editor={editor} /> : null}
    </fieldset>
  );
}

function TaskRow({
  control,
  plan,
  item,
  index,
}: {
  control: ComposerOrchestration;
  plan: TaskOrchestration;
  item: OrchestrationTask;
  index: number;
}) {
  const t = useDispatchLabels();
  const { intl } = useLCodeIntl();
  const { change, open } = control;
  const role = item.role ? (control.roles.get(item.role) ?? item.role) : t("autoRole");
  const label = item.kind === "agent" ? role : (item.workflow?.name ?? t(item.kind));
  const selected = item.selection ?? item.workflow?.selection;
  const display = selected ? formatPlanSelectionDisplay(selected, control.choices, intl) : null;
  const model = display
    ? display.available
      ? display.providerLabel + " / " + display.summary
      : t("missing")
    : item.kind === "agent"
      ? t("rolePlan")
      : "";
  const title = [label, model].filter(Boolean).join(" · ");
  const prior = plan.stages[index - 1];
  const canJoin = !!prior && !(item.kind === "main" && prior.some((prev) => prev.kind === "main"));
  return (
    <div className="flex min-w-0 items-center gap-1">
      <Button
        type="button"
        className="min-w-0 flex-1 flex-col items-start gap-0 rounded-lg px-1 py-1 text-left"
        variant="ghost"
        title={title + "\n" + item.task}
        data-testid="orchestration-row"
        onClick={() => open(item, index)}
      >
        <span className="w-full truncate text-ui-sm text-foreground-subtle">{title}</span>
        <span className="w-full truncate text-ui-base">{item.task}</span>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" size="icon-lg" variant="ghost" aria-label={t("action")}>
            <Ellipsis />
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
            disabled={plan.stages[index]!.length < 2}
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
    </div>
  );
}
