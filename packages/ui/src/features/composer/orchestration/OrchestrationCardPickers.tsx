import { useState } from "react";
import { ChevronDown } from "lucide-react";
import type { OrchestrationTask } from "@lcode/shared/lcode-protocol-v4";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { formatPlanSelectionDisplay } from "@/features/settings/model-plans/planModelHelpers.js";
import {
  type ComposerOrchestration,
  type OrchestrationTaskIssue,
  useDispatchLabels,
} from "./useComposerOrchestration.js";

export function OrchestrationRolePicker({
  control,
  item,
  index,
  hasOtherMain,
  issue,
}: {
  control: ComposerOrchestration;
  item: OrchestrationTask;
  index: number;
  hasOtherMain: boolean;
  issue?: OrchestrationTaskIssue;
}) {
  const t = useDispatchLabels();
  const [open, setOpen] = useState(false);
  const { updateTaskInline } = control;

  const roleText =
    item.kind === "main"
      ? t("main")
      : item.kind === "workflow"
        ? item.workflow?.name || t("workflow")
        : item.role
          ? (control.roles.get(item.role) ?? item.role)
          : t("autoRole");

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="orchestration-row-role"
          className={cn(
            "inline-flex max-w-36 cursor-pointer items-center gap-1 rounded-md border px-1.5 py-0.5 text-ui-xs font-medium transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
            issue === "missingRole" || issue === "workflowDisabled"
              ? "border-destructive/60 bg-destructive/10 text-destructive"
              : item.kind === "main"
                ? "border-transparent bg-primary/12 text-foreground"
                : item.kind === "workflow"
                  ? "border-transparent bg-info/12 text-foreground"
                  : "border-border/80 bg-surface/60 text-foreground",
          )}
        >
          <span className="truncate">{roleText}</span>
          <ChevronDown className="size-3 shrink-0 opacity-60" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56 p-1.5">
        <div className="px-2 py-1 text-ui-xs font-medium text-foreground-subtlest">
          {t("pickRoleTitle")}
        </div>
        <div className="max-h-56 space-y-0.5 overflow-y-auto">
          <button
            type="button"
            disabled={hasOtherMain}
            onClick={() => {
              updateTaskInline(item.id, (current) => ({
                id: current.id,
                kind: "main",
                task: current.task,
              }));
              setOpen(false);
            }}
            className={cn(
              "flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1 text-left text-ui-xs hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45",
              item.kind === "main" && "bg-selected font-medium",
            )}
          >
            <span>{t("main")}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              updateTaskInline(item.id, (current) => ({
                id: current.id,
                kind: "agent",
                task: current.task,
                ...(current.selection ? { selection: current.selection } : {}),
                ...(current.fallback ? { fallback: current.fallback } : {}),
                ...(current.retries !== undefined ? { retries: current.retries } : {}),
              }));
              setOpen(false);
            }}
            className={cn(
              "flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1 text-left text-ui-xs hover:bg-hover",
              item.kind === "agent" && !item.role && "bg-selected font-medium",
            )}
          >
            <span>{t("autoRole")}</span>
          </button>
          {[...control.roles].map(([roleId, label]) => (
            <button
              key={roleId}
              type="button"
              onClick={() => {
                updateTaskInline(item.id, (current) => ({
                  id: current.id,
                  kind: "agent",
                  task: current.task,
                  role: roleId,
                  ...(current.selection ? { selection: current.selection } : {}),
                  ...(current.fallback ? { fallback: current.fallback } : {}),
                  ...(current.retries !== undefined ? { retries: current.retries } : {}),
                }));
                setOpen(false);
              }}
              className={cn(
                "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-ui-xs hover:bg-hover",
                item.kind === "agent" && item.role === roleId && "bg-selected font-medium",
              )}
            >
              <span className="truncate">{label}</span>
            </button>
          ))}
          {control.workflows ? (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                control.open(
                  {
                    id: item.id,
                    kind: "workflow",
                    task: item.task,
                    workflow: item.workflow ?? {},
                  },
                  index,
                );
              }}
              className="mt-1 flex w-full cursor-pointer items-center justify-between border-t border-border/70 px-2 pt-1.5 pb-1 text-left text-ui-xs text-foreground-subtle hover:bg-hover hover:text-foreground"
            >
              <span>{t("switchToWorkflow")}</span>
            </button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function OrchestrationModelPicker({
  control,
  item,
  issue,
}: {
  control: ComposerOrchestration;
  item: OrchestrationTask;
  issue?: OrchestrationTaskIssue;
}) {
  const t = useDispatchLabels();
  const { intl } = useLCodeIntl();
  const [open, setOpen] = useState(false);

  if (item.kind === "main") return null;

  const selected = item.selection ?? item.workflow?.selection;
  const display = selected ? formatPlanSelectionDisplay(selected, control.choices, intl) : null;
  const modelText = display
    ? display.available
      ? `${display.providerLabel} / ${display.summary}`
      : t("missing")
    : item.kind === "agent"
      ? t("rolePlan")
      : t("workflowModel");

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="orchestration-row-model"
          className={cn(
            "inline-flex max-w-44 cursor-pointer items-center gap-1 rounded-md border px-1.5 py-0.5 text-ui-xs transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
            issue === "missingModel" || issue === "missingWorkflowModel"
              ? "border-destructive/60 bg-destructive/10 text-destructive"
              : "border-border/70 bg-surface/40 text-foreground-subtle hover:text-foreground",
          )}
        >
          <span className="truncate">{modelText}</span>
          <ChevronDown className="size-3 shrink-0 opacity-60" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-1.5">
        <div className="px-2 py-1 text-ui-xs font-medium text-foreground-subtlest">
          {t("pickModelTitle")}
        </div>
        <div className="max-h-60 space-y-0.5 overflow-y-auto">
          <button
            type="button"
            onClick={() => {
              control.updateTaskInline(item.id, (current) =>
                current.kind === "workflow"
                  ? { ...current, workflow: { ...current.workflow, selection: undefined } }
                  : { ...current, selection: undefined, fallback: undefined },
              );
              setOpen(false);
            }}
            className={cn(
              "flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1 text-left text-ui-xs hover:bg-hover",
              !selected && "bg-selected font-medium",
            )}
          >
            <span>{item.kind === "agent" ? t("rolePlan") : t("workflowModel")}</span>
          </button>
          {control.choices.map((choice) => {
            const isActive =
              selected?.providerId === choice.selection.providerId &&
              selected?.modelId === choice.selection.modelId;
            return (
              <button
                key={`${choice.selection.providerId}:${choice.selection.modelId}`}
                type="button"
                onClick={() => {
                  control.updateTaskInline(item.id, (current) =>
                    current.kind === "workflow"
                      ? {
                          ...current,
                          workflow: { ...current.workflow, selection: choice.selection },
                        }
                      : { ...current, selection: choice.selection },
                  );
                  setOpen(false);
                }}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-ui-xs hover:bg-hover",
                  isActive && "bg-selected font-medium",
                )}
              >
                <span className="min-w-0 truncate">{choice.displayName ?? choice.label}</span>
                {choice.providerName ? (
                  <span className="shrink-0 text-ui-xs text-foreground-subtlest">
                    {choice.providerName}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
