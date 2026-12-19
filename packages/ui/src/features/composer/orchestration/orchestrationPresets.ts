import type { OrchestrationTask, TaskOrchestration } from "@lcode/shared/lcode-protocol-v4";
import type { PlanChoice } from "@/features/settings/model-plans/planModelHelpers.js";
import { createOrchestrationTaskId } from "./orchestrationDraft.js";

export interface OrchestrationPreset {
  id: "plan-dev-review" | "investigate-fix-test" | "compare-models";
  title: string;
  description: string;
  build: () => TaskOrchestration;
}

function findMatchingRole(
  roles: ReadonlyMap<string, string>,
  keywords: readonly string[],
): string | undefined {
  for (const [id, label] of roles) {
    const haystack = `${id} ${label}`.toLowerCase();
    if (keywords.some((keyword) => haystack.includes(keyword))) {
      return id;
    }
  }
  return undefined;
}

function makeAgentTask(
  prefix: string,
  task: string,
  options?: { role?: string; selection?: PlanChoice["selection"] },
): OrchestrationTask {
  return {
    id: createOrchestrationTaskId(prefix),
    kind: "agent",
    task,
    ...(options?.role ? { role: options.role } : {}),
    ...(options?.selection ? { selection: options.selection } : {}),
  };
}

/** 根据当前宿主真实可用的角色、工作流与模型目录动态生成合法的编排骨架预设。 */
export function buildOrchestrationPresets(params: {
  t: (key: string) => string;
  roles: ReadonlyMap<string, string>;
  workflows: boolean;
  choices: readonly PlanChoice[];
}): OrchestrationPreset[] {
  const { t, roles, workflows, choices } = params;
  const backendRole = findMatchingRole(roles, ["backend", "server", "api", "后端"]);
  const frontendRole = findMatchingRole(roles, ["frontend", "ui", "web", "前端"]);
  const reviewerRole = findMatchingRole(roles, ["review", "audit", "审查"]);
  const testerRole = findMatchingRole(roles, ["test", "qa", "测试"]);
  const architectRole = findMatchingRole(roles, ["architect", "design", "架构"]);

  const firstChoice = choices[0]?.selection;
  const secondChoice = choices.find(
    (choice) =>
      firstChoice &&
      (choice.selection.providerId !== firstChoice.providerId ||
        choice.selection.modelId !== firstChoice.modelId),
  )?.selection;

  return [
    {
      id: "plan-dev-review",
      title: t("preset.planDevReview.title"),
      description: t("preset.planDevReview.desc"),
      build: () => ({
        mode: "steps",
        stages: [
          [
            {
              id: createOrchestrationTaskId("plan"),
              kind: "main",
              task: t("preset.planDevReview.step1"),
            },
          ],
          [
            makeAgentTask("impl-a", t("preset.planDevReview.step2a"), { role: backendRole }),
            makeAgentTask("impl-b", t("preset.planDevReview.step2b"), { role: frontendRole }),
          ],
          [
            workflows
              ? {
                  id: createOrchestrationTaskId("review"),
                  kind: "workflow",
                  task: t("preset.planDevReview.step3"),
                  workflow: { name: "review-diff" },
                }
              : makeAgentTask("review", t("preset.planDevReview.step3"), { role: reviewerRole }),
          ],
        ],
      }),
    },
    {
      id: "investigate-fix-test",
      title: t("preset.investigateFix.title"),
      description: t("preset.investigateFix.desc"),
      build: () => ({
        mode: "steps",
        stages: [
          [
            workflows
              ? {
                  id: createOrchestrationTaskId("investigate"),
                  kind: "workflow",
                  task: t("preset.investigateFix.step1"),
                  workflow: { name: "deep-investigate" },
                }
              : makeAgentTask("investigate", t("preset.investigateFix.step1"), {
                  role: architectRole,
                }),
          ],
          [makeAgentTask("fix", t("preset.investigateFix.step2"), { role: backendRole })],
          [makeAgentTask("verify", t("preset.investigateFix.step3"), { role: testerRole })],
        ],
      }),
    },
    {
      id: "compare-models",
      title: t("preset.compareModels.title"),
      description: t("preset.compareModels.desc"),
      build: () => ({
        mode: "steps",
        stages: [
          [
            makeAgentTask("opt-a", t("preset.compareModels.step1a"), {
              role: architectRole,
              selection: firstChoice,
            }),
            makeAgentTask("opt-b", t("preset.compareModels.step1b"), {
              role: architectRole,
              selection: secondChoice ?? firstChoice,
            }),
          ],
          [
            {
              id: createOrchestrationTaskId("decide"),
              kind: "main",
              task: t("preset.compareModels.step2"),
            },
          ],
        ],
      }),
    },
  ];
}
