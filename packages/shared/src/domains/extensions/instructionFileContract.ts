import { z } from "zod";

const path = z.string().trim().min(1).max(4096);
export const instructionFileScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("personal") }).strict(),
  z
    .object({
      kind: z.literal("project"),
      workingDirectory: path,
      memberRoot: path.optional(),
      target: z.literal("directory").optional(),
    })
    .strict(),
]);
export const instructionFileSaveSchema = z
  .object({
    scope: instructionFileScopeSchema,
    expectedPath: path,
    expectedRevision: z.string().nullable(),
    operationId: z.uuid().optional(),
    targetId: z.string().length(64).optional(),
    baseContent: z.string().max(131_072).optional(),
    content: z.string().max(131_072),
  })
  .strict();

export const instructionUndoSchema = instructionFileSaveSchema
  .pick({ scope: true, expectedPath: true })
  .extend({ operationId: z.uuid() });
export type InstructionUndo = z.infer<typeof instructionUndoSchema>;
export type InstructionFileScope = z.infer<typeof instructionFileScopeSchema>;
export type InstructionFileSave = z.infer<typeof instructionFileSaveSchema>;
export const DIRECTORY_INSTRUCTIONS_DEFERRED = "directory_instructions_deferred";
export const DIRECTORY_INSTRUCTIONS_DEFERRED_MESSAGE =
  "The target directory instructions have just been loaded. Review them in the next request before deciding whether to call this tool again.";
export const DIRECTORY_RULE_INHERIT_MARKER = "<!-- lcode:inherit -->";
const directoryMutationTools = new Set(["Write", "Edit", "Bash", "BashBatch", "Git"]);
export const canDeferForDirectoryInstructions = (tool: string) => directoryMutationTools.has(tool);

const directoryPath = z.string().min(1).max(32768);
export const directoryInstructionTargetSchema = z.strictObject({ path: directoryPath });
export const instructionProjectFactsSchema = z.strictObject({
  root: directoryPath,
  packageManager: z.enum(["pnpm", "yarn", "npm", "bun"]).optional(),
  scripts: z.array(z.string().min(1).max(120)).max(32),
  files: z.array(z.string().min(1).max(120)).max(16),
});
export const directoryInstructionSourceSchema = z.strictObject({
  directory: directoryPath,
  path: directoryPath.optional(),
  revision: z.string().max(128).optional(),
  status: z.enum(["loaded", "facts", "missing", "unavailable", "limited"]),
  facts: instructionProjectFactsSchema.optional(),
  sources: z
    .array(
      z.strictObject({
        path: directoryPath,
        revision: z.string().max(128),
        truncated: z.boolean(),
      }),
    )
    .max(32)
    .optional(),
});
export const directoryInstructionSchema = directoryInstructionSourceSchema.extend({
  content: z.string().max(102400).optional(),
});
export const appliedDirectoryInstructionSchema = directoryInstructionSourceSchema.extend({
  memberRoot: directoryPath,
  workspaceIdentity: directoryPath.optional(),
  memberId: z.string().max(200).optional(),
  bindingId: z.string().max(200).optional(),
  label: z.string().max(80).optional(),
});
export const DIRECTORY_INSTRUCTION_MAX_SOURCES = 80;
export const appliedDirectoryInstructionsSchema = z
  .array(appliedDirectoryInstructionSchema)
  .max(DIRECTORY_INSTRUCTION_MAX_SOURCES);
export const directoryInstructionSnapshotsSchema = z
  .array(
    appliedDirectoryInstructionSchema.extend({ content: directoryInstructionSchema.shape.content }),
  )
  .max(DIRECTORY_INSTRUCTION_MAX_SOURCES);
export type DirectoryInstructionSource = z.infer<typeof directoryInstructionSourceSchema>;
export type DirectoryInstruction = z.infer<typeof directoryInstructionSchema>;
export type AppliedDirectoryInstruction = z.infer<typeof appliedDirectoryInstructionSchema>;
export type DirectoryInstructionSnapshot = z.infer<
  typeof directoryInstructionSnapshotsSchema
>[number];
export type InstructionProjectFacts = z.infer<typeof instructionProjectFactsSchema>;
export interface InstructionFile {
  path: string;
  workingDirectory?: string;
  revision: string | null;
  content: string;
  automatic?: DirectoryInstructionSource;
  effectiveContent?: string;
  targetId?: string;
  directoryTargetId?: string;
  lastOperationId?: string;
  pendingOperationId?: string;
  /** 由执行端声明，旧 Host 不提供精确目录写入。 */
  directoryTargetPath?: string;
}
