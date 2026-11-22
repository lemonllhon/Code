import { z } from "zod";

const path = z.string().trim().min(1).max(4096);
export const instructionFileScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("personal") }).strict(),
  z.object({ kind: z.literal("project"), workingDirectory: path }).strict(),
]);
export const instructionFileSaveSchema = z
  .object({
    scope: instructionFileScopeSchema,
    expectedPath: path,
    expectedRevision: z.string().nullable(),
    content: z.string().max(131_072),
  })
  .strict();

export type InstructionFileScope = z.infer<typeof instructionFileScopeSchema>;
export type InstructionFileSave = z.infer<typeof instructionFileSaveSchema>;
export interface InstructionFile {
  path: string;
  workingDirectory?: string;
  revision: string | null;
  content: string;
}
