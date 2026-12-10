import type { ModelSelection } from "../providers/model-selection.js";
import { isProjectCombinationId } from "../workspace-git/localProjects.js";
import type {
  ProjectPromptFallback,
  PromptEntry,
  PromptGroup,
  PromptLibrary,
  PromptRunInstruction,
} from "./promptManagement.js";

/** 旧配置继续按工作区读取。同目录的组合使用独立身份，避免互相覆盖提示词策略。 */
export function resolveProjectPromptKey(workspaceKey: string, projectId?: string): string {
  return projectId && isProjectCombinationId(projectId) ? projectId : workspaceKey;
}

export function promptGroupKey(group: PromptGroup): string {
  return JSON.stringify([group.project ?? null, group.folders]);
}

/** 原有文件只持有提示词路径，投影时把完整路径并成一组，保留名称和成员身份。 */
export function listPromptGroups(library: PromptLibrary, scope?: string) {
  const visible = (project?: string) => scope === undefined || !project || project === scope;
  const groups = new Map<string, PromptGroup & { prompts: PromptEntry[] }>();
  for (const group of library.groups ?? []) {
    if (visible(group.project)) {
      groups.set(promptGroupKey(group), { ...group, prompts: [] });
    }
  }
  for (const prompt of library.prompts) {
    if (prompt.archived || !visible(prompt.project)) continue;
    const key = promptGroupKey(prompt);
    const group = groups.get(key) ?? {
      project: prompt.project,
      folders: prompt.folders,
      prompts: [],
    };
    group.prompts.push(prompt);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export function promptInstructionMatchesModel(
  instruction: PromptRunInstruction,
  selection: { providerId: string; modelId: string },
): boolean {
  return samePromptModel(instruction.selection, selection);
}

export function samePromptModel(left: ModelSelection, right: ModelSelection): boolean {
  return left.providerId === right.providerId && left.modelId === right.modelId;
}

export interface ProjectPromptPolicy {
  enabled: boolean;
  instruction: PromptRunInstruction | null;
}

export function getProjectPromptFallback(
  library: PromptLibrary,
  projectKey: string,
): ProjectPromptFallback {
  return (
    library.projectFallbacks?.find((entry) => entry.project === projectKey)?.fallback ?? {
      kind: "none",
    }
  );
}

export function readProjectPromptPolicy(
  library: PromptLibrary,
  projectKey: string,
  selection: ModelSelection,
): ProjectPromptPolicy {
  const enabled = !library.autoApplyDisabledProjects?.includes(projectKey);
  const matches = listPromptPlans(library, projectKey, selection);
  const binding = matches.find((plan) => plan.isDefault) ?? matches[0];
  if (binding) return { enabled, instruction: binding.instruction };
  const fallback = getProjectPromptFallback(library, projectKey);
  if (fallback.kind === "none") return { enabled, instruction: null };
  const groupKey = fallback.kind === "group" ? promptGroupKey(fallback) : undefined;
  const promptId =
    fallback.kind === "prompt"
      ? fallback.promptId
      : library.groups?.find((group) => promptGroupKey(group) === groupKey)?.defaultPromptId;
  const prompt = library.prompts.find(
    (entry) =>
      entry.id === promptId &&
      !entry.archived &&
      (!entry.project || entry.project === projectKey) &&
      (groupKey === undefined || promptGroupKey(entry) === groupKey),
  );
  const revision = prompt?.versions.at(-1);
  return {
    enabled,
    instruction:
      prompt && revision
        ? {
            planId: prompt.id,
            title: prompt.title,
            promptId: prompt.id,
            promptTitle: prompt.title,
            version: revision.version,
            content: revision.content,
            selection,
          }
        : null,
  };
}

export function listPromptPlans(
  library: PromptLibrary,
  projectKey: string,
  selection?: ModelSelection,
) {
  const entries = new Map(library.prompts.map((prompt) => [prompt.id, prompt]));
  return library.plans
    .filter(
      (plan) =>
        plan.project === projectKey && (!selection || samePromptModel(plan.selection, selection)),
    )
    .flatMap((plan) => {
      const prompt = entries.get(plan.promptId);
      const revision =
        plan.version === null
          ? prompt?.versions.at(-1)
          : prompt?.versions.find((item) => item.version === plan.version);
      // 目录分组保留旧项目归属，显式模型绑定以绑定条目的目标项目为准。
      if (!prompt || prompt.archived || !revision) return [];
      const instruction: PromptRunInstruction = {
        planId: plan.id,
        title: plan.title,
        promptId: prompt.id,
        promptTitle: prompt.title,
        version: revision.version,
        content: revision.content,
        selection: plan.selection,
      };
      return [{ ...plan, instruction }];
    });
}
