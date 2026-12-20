import type { ModelSelection } from "@lcode/shared";
import type { OrchestrationTask } from "@lcode/shared/lcode-protocol-v4";
import {
  findPlanChoice,
  type PlanChoice,
} from "@/features/settings/model-plans/planModelHelpers.js";

export type OrchestrationTaskIssue =
  | "emptyTask"
  | "missingRole"
  | "workflowDisabled"
  | "missingModel"
  | "missingFallback"
  | "missingWorkflowModel";

export function optionAvailable(choices: readonly PlanChoice[], selection?: ModelSelection) {
  if (!selection) return true;
  const choice = findPlanChoice([...choices], selection);
  return (
    !!choice &&
    (!selection.options?.reasoningLevel ||
      choice.reasoningLevel.includes(selection.options.reasoningLevel)) &&
    (!selection.options?.speed || choice.speed.includes(selection.options.speed))
  );
}

export function inspectOrchestrationTaskIssue(
  task: OrchestrationTask,
  ctx: {
    roles: ReadonlyMap<string, string>;
    workflows: boolean;
    choices: readonly PlanChoice[];
    allowEmptyTask?: boolean;
  },
): OrchestrationTaskIssue | null {
  if (!task.task.trim() && !ctx.allowEmptyTask) return "emptyTask";
  if (task.kind === "workflow" && !ctx.workflows) return "workflowDisabled";
  if (task.role && !ctx.roles.has(task.role)) return "missingRole";
  if (!optionAvailable(ctx.choices, task.selection)) return "missingModel";
  if (!optionAvailable(ctx.choices, task.fallback)) return "missingFallback";
  if (
    task.workflow &&
    (!optionAvailable(ctx.choices, task.workflow.selection) ||
      (task.workflow.actors ?? []).some((actor) => !optionAvailable(ctx.choices, actor.selection)))
  ) {
    return "missingWorkflowModel";
  }
  return null;
}
