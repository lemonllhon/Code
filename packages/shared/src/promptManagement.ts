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
const version = z.number().int().positive();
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
  })
  .strict();
export const promptLibraryChangeSchema = z.discriminatedUnion("kind", [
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
  return { revision: 0, prompts: [], plans: [] };
}

export function applyPromptLibraryChange(
  library: PromptLibrary,
  change: PromptLibraryChange,
  generatedId: string,
): PromptLibrary {
  let { prompts, plans } = library;
  switch (change.kind) {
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
  return promptLibrarySchema.parse({ revision: library.revision + 1, prompts, plans });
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
