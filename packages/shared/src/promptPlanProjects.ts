import type { PromptEntry, PromptLibraryChange, PromptPlan } from "./promptManagement.js";
import { samePromptModel } from "./promptResolution.js";

function matchesSnapshot(plan: PromptPlan, expected: PromptPlan | undefined): boolean {
  return Boolean(
    expected &&
    plan.project === expected.project &&
    plan.promptId === expected.promptId &&
    plan.title === expected.title &&
    plan.version === expected.version &&
    plan.isDefault === expected.isDefault &&
    samePromptModel(plan.selection, expected.selection) &&
    plan.selection.options?.reasoningLevel === expected.selection.options?.reasoningLevel &&
    plan.selection.options?.speed === expected.selection.options?.speed,
  );
}

export function savePlanProjects(
  plans: PromptPlan[],
  prompts: PromptEntry[],
  change: Extract<PromptLibraryChange, { kind: "savePlanProjects" }>,
  generatedId: string,
): PromptPlan[] {
  const expectedById = new Map(change.expectedPlans.map((plan) => [plan.id, plan]));
  const previous = plans.filter((plan) => expectedById.has(plan.id));
  // 目录实时更新时，旧表单仍持有用户打开时的成员。保存前核对这些成员，避免覆盖别处的编辑。
  if (
    previous.length !== expectedById.size ||
    previous.some(
      (plan) =>
        plan.promptId !== change.promptId || !matchesSnapshot(plan, expectedById.get(plan.id)),
    )
  ) {
    throw new Error("The binding changed. Reopen it before saving.");
  }
  const projects = new Set(change.projects);
  if (!projects.size) {
    if (!previous.length) throw new Error("Select at least one project");
    return plans.filter((plan) => !expectedById.has(plan.id));
  }
  const prompt = prompts.find((entry) => entry.id === change.promptId && !entry.archived);
  const { promptId, title, selection, version } = change;
  if (!prompt || (version !== null && !prompt.versions.some((item) => item.version === version))) {
    throw new Error("Prompt version is unavailable");
  }
  const previousByProject = new Map(previous.map((plan) => [plan.project, plan]));
  if (previousByProject.size !== previous.length) throw new Error("Select one binding per project");
  for (const plan of plans) {
    if (!projects.has(plan.project) || !samePromptModel(plan.selection, selection)) continue;
    const original = previousByProject.get(plan.project);
    if (!original || !samePromptModel(original.selection, selection)) {
      throw new Error(
        `This provider model is already bound to a prompt in project ${plan.project}`,
      );
    }
  }
  return [
    ...plans.flatMap((plan) => {
      if (!expectedById.has(plan.id)) return [plan];
      return projects.has(plan.project) ? [{ ...plan, title, selection, version }] : [];
    }),
    ...[...projects]
      .filter((project) => !previousByProject.has(project))
      .map((project, index) => ({
        id: `${generatedId}-${index + 1}`,
        project,
        promptId,
        title,
        selection,
        version,
        isDefault: false,
      })),
  ];
}
