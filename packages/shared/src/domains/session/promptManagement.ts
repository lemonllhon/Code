import { z } from "zod";
import { savePlanProjects } from "./promptPlanProjects.js";
import { modelSelectionSchema } from "../providers/model-selection.js";
import { listPromptGroups, promptGroupKey, samePromptModel } from "./promptResolution.js";

const id = z.string().trim().min(1).max(160);
const project = z.string().trim().min(1).max(4096);
const title = z.string().trim().min(1).max(160);
const content = z
  .string()
  .max(32_768)
  .refine((value) => Boolean(value.trim()));
const folders = z.array(title).max(8);
const promptGroupSchema = z
  .object({ folders, project: project.optional(), defaultPromptId: id.optional() })
  .strict();
const projectPromptFallbackSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z.object({ kind: z.literal("prompt"), promptId: id }).strict(),
  z.object({ kind: z.literal("group"), folders, project: project.optional() }).strict(),
]);
const version = z.number().int().positive();
export const LCODE_PROMPT_LIBRARY_FILE_ENV = "LCODE_PROMPT_LIBRARY_FILE";
const promptEntrySchema = z
  .object({
    id,
    title,
    folders,
    project: project.optional(),
    archived: z.literal(true).optional(),
    versionHighWaterMark: version.optional(),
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
    projectFallbacks: z
      .array(z.object({ project, fallback: projectPromptFallbackSchema }).strict())
      .max(2000)
      .default([]),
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
      defaultPromptId: id.nullable().optional(),
    })
    .strict(),
  z.object({ kind: z.literal("deleteGroup"), project: project.optional(), folders }).strict(),
  z
    .object({ kind: z.literal("setProjectDefaultPromptPlan"), project, planId: id.nullable() })
    .strict(),
  z
    .object({
      kind: z.literal("setProjectPromptFallback"),
      project,
      fallback: projectPromptFallbackSchema,
    })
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
  z.object({ kind: z.literal("deletePromptVersion"), id, version }).strict(),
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
  z
    .object({
      kind: z.literal("savePlanProjects"),
      expectedPlans: z.array(promptPlanSchema).max(2000),
      projects: z.array(project).max(2000),
      promptId: id,
      title,
      selection: modelSelectionSchema,
      version: version.nullable(),
    })
    .strict(),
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
export type PromptLibrary = z.infer<typeof promptLibrarySchema>;
export type PromptLibraryChange = z.infer<typeof promptLibraryChangeSchema>;
export type ProjectPromptFallback = z.infer<typeof projectPromptFallbackSchema>;
export type PromptGroup = z.infer<typeof promptGroupSchema>;
export type PromptEntry = z.infer<typeof promptEntrySchema>;
export type PromptPlan = z.infer<typeof promptPlanSchema>;
export type PromptRunInstruction = z.infer<typeof promptRunInstructionSchema>;
export type PromptRequestRecord = z.infer<typeof promptRequestRecordSchema>;
export function emptyPromptLibrary(): PromptLibrary {
  return {
    revision: 0,
    prompts: [],
    plans: [],
    groups: [],
    projectFallbacks: [],
    autoApplyDisabledProjects: [],
  };
}

export function applyPromptLibraryChange(
  library: PromptLibrary,
  change: PromptLibraryChange,
  generatedId: string,
): PromptLibrary {
  let {
    prompts,
    plans,
    groups = [],
    projectFallbacks = [],
    autoApplyDisabledProjects = [],
  } = library;
  switch (change.kind) {
    case "saveGroup": {
      const previous = change.previousFolders
        ? promptGroupKey({ project: change.project, folders: change.previousFolders })
        : undefined;
      const available = listPromptGroups(library, change.project ?? "");
      const current = available.find((entry) => promptGroupKey(entry) === previous);
      if (previous && !current) {
        throw new Error("Prompt group is unavailable in this scope");
      }
      const defaultPromptId =
        change.defaultPromptId === undefined
          ? current?.defaultPromptId
          : (change.defaultPromptId ?? undefined);
      if (defaultPromptId && !current?.prompts.some((prompt) => prompt.id === defaultPromptId)) {
        throw new Error("The default prompt must belong to this group");
      }
      const group: PromptGroup = {
        project: change.project,
        folders: current?.folders.join(" / ") === change.name ? current.folders : [change.name],
        defaultPromptId,
      };
      const key = promptGroupKey(group);
      if (key === previous && defaultPromptId === current?.defaultPromptId) return library;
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
      if (key !== previous) {
        prompts = prompts.map((entry) =>
          !entry.archived && promptGroupKey(entry) === previous
            ? { ...entry, folders: group.folders }
            : entry,
        );
        projectFallbacks = projectFallbacks.map((entry) =>
          entry.fallback.kind === "group" && promptGroupKey(entry.fallback) === previous
            ? {
                ...entry,
                fallback: { kind: "group", project: group.project, folders: group.folders },
              }
            : entry,
        );
      }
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
      projectFallbacks = projectFallbacks.filter(
        ({ fallback }) => fallback.kind !== "group" || promptGroupKey(fallback) !== key,
      );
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
    case "setProjectPromptFallback": {
      const { fallback } = change;
      if (
        fallback.kind !== "none" &&
        !listPromptGroups(library, change.project).some((group) =>
          fallback.kind === "group"
            ? promptGroupKey(group) === promptGroupKey(fallback)
            : group.prompts.some((prompt) => prompt.id === fallback.promptId),
        )
      ) {
        throw new Error("The fallback is unavailable in this project");
      }
      projectFallbacks = [
        ...projectFallbacks.filter((entry) => entry.project !== change.project),
        ...(fallback.kind === "none" ? [] : [{ project: change.project, fallback }]),
      ];
      break;
    }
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
              {
                version: Math.max(latest?.version ?? 0, previous?.versionHighWaterMark ?? 0) + 1,
                content: change.content,
              },
            ];
      prompts = [
        ...prompts.filter((prompt) => prompt.id !== change.id),
        {
          id: change.id ?? generatedId,
          title: change.title,
          folders: change.folders,
          ...(change.project ? { project: change.project } : {}),
          versionHighWaterMark: previous?.versionHighWaterMark,
          versions,
        },
      ];
      break;
    }
    case "deletePromptVersion": {
      const prompt = prompts.find((entry) => entry.id === change.id && !entry.archived);
      const versions = prompt?.versions.filter((item) => item.version !== change.version);
      if (!prompt || !versions?.length || versions.length === prompt.versions.length) {
        throw new Error("Select an existing prompt version and keep at least one version");
      }
      // 运行和队列快照仍引用被删版本，后续保存不能重用这个编号。
      const versionHighWaterMark = Math.max(prompt.versionHighWaterMark ?? 0, change.version);
      prompts = prompts.map((entry) =>
        entry === prompt ? { ...entry, versions, versionHighWaterMark } : entry,
      );
      plans = plans.map((entry) =>
        entry.promptId === change.id && entry.version === change.version
          ? { ...entry, version: null }
          : entry,
      );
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
      if (
        (!previous || !samePromptModel(previous.selection, change.selection)) &&
        plans.some(
          (plan) =>
            plan.project === change.project && samePromptModel(plan.selection, change.selection),
        )
      ) {
        throw new Error("This provider model is already bound to a prompt in this project");
      }
      const saved = {
        id: change.id ?? generatedId,
        project: change.project,
        promptId: change.promptId,
        title: change.title,
        selection: change.selection,
        version: change.version,
        isDefault: change.makeDefault,
      };
      plans = [
        ...plans.map((plan) => {
          if (plan.id === change.id) return saved;
          return change.makeDefault && plan.project === change.project && plan.isDefault
            ? { ...plan, isDefault: false }
            : plan;
        }),
        ...(previous ? [] : [saved]),
      ];
      break;
    }
    case "deletePlan":
      plans = plans.filter((plan) => plan.id !== change.id);
      break;
    case "savePlanProjects":
      plans = savePlanProjects(plans, prompts, change, generatedId);
      break;
  }
  if (
    change.kind === "archivePrompt" ||
    change.kind === "savePrompt" ||
    change.kind === "deleteGroup"
  ) {
    const active = new Map(
      prompts.filter((prompt) => !prompt.archived).map((prompt) => [prompt.id, prompt]),
    );
    groups = groups.map((group) => {
      if (!group.defaultPromptId) return group;
      const member = active.get(group.defaultPromptId);
      return member && promptGroupKey(member) === promptGroupKey(group)
        ? group
        : { ...group, defaultPromptId: undefined };
    });
    projectFallbacks = projectFallbacks.filter(
      ({ fallback }) => fallback.kind !== "prompt" || active.has(fallback.promptId),
    );
  }
  return promptLibrarySchema.parse({
    revision: library.revision + 1,
    prompts,
    plans,
    groups,
    projectFallbacks,
    autoApplyDisabledProjects,
  });
}
