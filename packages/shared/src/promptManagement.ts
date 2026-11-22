import { z } from "zod";
import { modelSelectionSchema } from "./model-selection.js";

const id = z.string().trim().min(1).max(160);
const project = z.string().trim().min(1).max(4096);
const title = z.string().trim().min(1).max(160);
const content = z
  .string()
  .max(32_768)
  .refine((value) => Boolean(value.trim()));
const folders = z.array(title).max(8);
const promptGroupSchema = z.object({ folders, project: project.optional() }).strict();
const version = z.number().int().positive();
export const LCODE_PROMPT_LIBRARY_FILE_ENV = "LCODE_PROMPT_LIBRARY_FILE";
const promptEntrySchema = z
  .object({
    id,
    title,
    folders,
    project: project.optional(),
    archived: z.literal(true).optional(),
    versions: z.array(z.object({ version, content }).strict()).min(1).max(200),
  })
  .strict();
const promptPlanSchema = z
  .object({
    id,
    project,
    promptId: id,
    title,
    selection: modelSelectionSchema,
    version: version.nullable(),
    isDefault: z.boolean(),
  })
  .strict();

export const promptLibrarySchema = z
  .object({
    revision: z.number().int().nonnegative(),
    prompts: z.array(promptEntrySchema).max(1000),
    plans: z.array(promptPlanSchema).max(2000),
    groups: z.array(promptGroupSchema).max(1000).default([]),
    autoApplyDisabledProjects: z.array(project).max(2000).default([]),
  })
  .strict();
export const promptLibraryChangeSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("saveGroup"),
      project: project.optional(),
      previousFolders: folders.optional(),
      name: title,
    })
    .strict(),
  z.object({ kind: z.literal("deleteGroup"), project: project.optional(), folders }).strict(),
  z
    .object({ kind: z.literal("setProjectDefaultPromptPlan"), project, planId: id.nullable() })
    .strict(),
  z
    .object({ kind: z.literal("setProjectPromptAutoApply"), project, enabled: z.boolean() })
    .strict(),
  z
    .object({
      kind: z.literal("savePrompt"),
      id: id.optional(),
      title,
      folders,
      project: project.optional(),
      content,
    })
    .strict(),
  z.object({ kind: z.literal("archivePrompt"), id }).strict(),
  z
    .object({
      kind: z.literal("savePlan"),
      id: id.optional(),
      project,
      promptId: id,
      title,
      selection: modelSelectionSchema,
      version: version.nullable(),
      makeDefault: z.boolean(),
    })
    .strict(),
  z.object({ kind: z.literal("deletePlan"), id }).strict(),
]);
export const promptRunInstructionSchema = z
  .object({
    planId: id,
    title,
    promptId: id,
    promptTitle: title,
    version,
    content,
    selection: modelSelectionSchema,
  })
  .strict();
export const promptRequestRecordSchema = z
  .object({
    instruction: promptRunInstructionSchema.nullable(),
    providerId: z.string().min(1),
    modelId: z.string().min(1),
  })
  .strict();
export const instructionFileScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("personal") }).strict(),
  z.object({ kind: z.literal("project"), workingDirectory: project }).strict(),
]);
export const instructionFileSaveSchema = z
  .object({
    scope: instructionFileScopeSchema,
    expectedPath: project,
    expectedRevision: z.string().nullable(),
    content: z.string().max(131_072),
  })
  .strict();

export type PromptLibrary = z.infer<typeof promptLibrarySchema>;
export type PromptLibraryChange = z.infer<typeof promptLibraryChangeSchema>;
export type PromptGroup = z.infer<typeof promptGroupSchema>;
export type PromptEntry = z.infer<typeof promptEntrySchema>;
export type PromptPlan = z.infer<typeof promptPlanSchema>;
export type PromptRunInstruction = z.infer<typeof promptRunInstructionSchema>;
export type PromptRequestRecord = z.infer<typeof promptRequestRecordSchema>;
export type InstructionFileScope = z.infer<typeof instructionFileScopeSchema>;
export type InstructionFileSave = z.infer<typeof instructionFileSaveSchema>;
export interface InstructionFile {
  path: string;
  workingDirectory?: string;
  revision: string | null;
  content: string;
}

export function emptyPromptLibrary(): PromptLibrary {
  return { revision: 0, prompts: [], plans: [], groups: [], autoApplyDisabledProjects: [] };
}

export function promptGroupKey(group: PromptGroup): string {
  return JSON.stringify([group.project ?? null, group.folders]);
}

/** 原有文件只持有提示词路径，投影时把完整路径并成一组，保留名称和成员身份。 */
export function listPromptGroups(library: PromptLibrary, scope: string) {
  const groups = new Map<string, PromptGroup & { prompts: PromptEntry[] }>();
  for (const group of library.groups ?? []) {
    if (!group.project || group.project === scope) {
      groups.set(promptGroupKey(group), { ...group, prompts: [] });
    }
  }
  for (const prompt of library.prompts) {
    if (prompt.archived || (prompt.project && prompt.project !== scope)) continue;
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

export function applyPromptLibraryChange(
  library: PromptLibrary,
  change: PromptLibraryChange,
  generatedId: string,
): PromptLibrary {
  let { prompts, plans, groups = [], autoApplyDisabledProjects = [] } = library;
  switch (change.kind) {
    case "saveGroup": {
      const group = { project: change.project, folders: [change.name] };
      const key = promptGroupKey(group);
      const previous = change.previousFolders
        ? promptGroupKey({ project: change.project, folders: change.previousFolders })
        : undefined;
      if (key === previous) return library;
      const available = listPromptGroups(library, change.project ?? "");
      if (previous && !available.some((entry) => promptGroupKey(entry) === previous)) {
        throw new Error("Prompt group is unavailable in this scope");
      }
      if (
        available.some(
          (entry) =>
            entry.project === change.project &&
            promptGroupKey(entry) !== previous &&
            entry.folders.join(" / ") === change.name,
        )
      ) {
        throw new Error("A group with this name already exists");
      }
      groups = [...groups.filter((entry) => promptGroupKey(entry) !== previous), group];
      prompts = prompts.map((entry) =>
        !entry.archived && promptGroupKey(entry) === previous
          ? { ...entry, folders: group.folders }
          : entry,
      );
      break;
    }
    case "deleteGroup": {
      const key = promptGroupKey(change);
      const removed = new Set(
        prompts.filter((entry) => promptGroupKey(entry) === key).map((entry) => entry.id),
      );
      groups = groups.filter((group) => promptGroupKey(group) !== key);
      prompts = prompts.map((entry) =>
        removed.has(entry.id) ? { ...entry, archived: true } : entry,
      );
      plans = plans.filter((plan) => !removed.has(plan.promptId));
      break;
    }
    case "setProjectDefaultPromptPlan":
      if (
        change.planId &&
        !plans.some((plan) => plan.project === change.project && plan.id === change.planId)
      ) {
        throw new Error("Plan is unavailable in this project");
      }
      plans = plans.map((plan) =>
        plan.project === change.project ? { ...plan, isDefault: plan.id === change.planId } : plan,
      );
      break;
    case "setProjectPromptAutoApply":
      autoApplyDisabledProjects = [
        ...autoApplyDisabledProjects.filter((entry) => entry !== change.project),
        ...(change.enabled ? [] : [change.project]),
      ];
      break;
    case "savePrompt": {
      const previous = prompts.find((prompt) => prompt.id === change.id);
      if (change.id && (!previous || previous.archived || previous.project !== change.project)) {
        throw new Error("Prompt is unavailable in this scope");
      }
      const latest = previous?.versions.at(-1);
      const versions =
        latest?.content === change.content
          ? previous!.versions
          : [
              ...(previous?.versions ?? []),
              { version: (latest?.version ?? 0) + 1, content: change.content },
            ];
      prompts = [
        ...prompts.filter((prompt) => prompt.id !== change.id),
        {
          id: change.id ?? generatedId,
          title: change.title,
          folders: change.folders,
          ...(change.project ? { project: change.project } : {}),
          versions,
        },
      ];
      break;
    }
    case "archivePrompt":
      prompts = prompts.map((prompt) =>
        prompt.id === change.id ? { ...prompt, archived: true } : prompt,
      );
      plans = plans.filter((plan) => plan.promptId !== change.id);
      break;
    case "savePlan": {
      const prompt = prompts.find((candidate) => candidate.id === change.promptId);
      if (
        !prompt ||
        prompt.archived ||
        (prompt.project && prompt.project !== change.project) ||
        (change.version !== null &&
          !prompt.versions.some((item) => item.version === change.version))
      ) {
        throw new Error("Prompt version is unavailable in this project");
      }
      const previous = plans.find((plan) => plan.id === change.id);
      if (change.id && (!previous || previous.project !== change.project)) {
        throw new Error("Plan is unavailable in this project");
      }
      plans = [
        ...plans
          .filter((plan) => plan.id !== change.id)
          .map((plan) =>
            change.makeDefault && plan.project === change.project
              ? { ...plan, isDefault: false }
              : plan,
          ),
        {
          id: change.id ?? generatedId,
          project: change.project,
          promptId: change.promptId,
          title: change.title,
          selection: change.selection,
          version: change.version,
          isDefault: change.makeDefault,
        },
      ];
      break;
    }
    case "deletePlan":
      plans = plans.filter((plan) => plan.id !== change.id);
      break;
  }
  return promptLibrarySchema.parse({
    revision: library.revision + 1,
    prompts,
    plans,
    groups,
    autoApplyDisabledProjects,
  });
}

export interface ProjectPromptPolicy {
  enabled: boolean;
  instruction: PromptRunInstruction | null;
}

export function readProjectPromptPolicy(
  library: PromptLibrary,
  projectKey: string,
): ProjectPromptPolicy {
  return {
    enabled: !library.autoApplyDisabledProjects?.includes(projectKey),
    instruction:
      listPromptPlans(library, projectKey).find((plan) => plan.isDefault)?.instruction ?? null,
  };
}

export function listPromptPlans(library: PromptLibrary, projectKey: string) {
  const entries = new Map(library.prompts.map((prompt) => [prompt.id, prompt]));
  return library.plans
    .filter((plan) => plan.project === projectKey)
    .flatMap((plan) => {
      const prompt = entries.get(plan.promptId);
      const revision =
        plan.version === null
          ? prompt?.versions.at(-1)
          : prompt?.versions.find((item) => item.version === plan.version);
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

export function promptInstructionMatchesModel(
  instruction: PromptRunInstruction,
  selection: { providerId: string; modelId: string },
): boolean {
  return (
    instruction.selection.providerId === selection.providerId &&
    instruction.selection.modelId === selection.modelId
  );
}
