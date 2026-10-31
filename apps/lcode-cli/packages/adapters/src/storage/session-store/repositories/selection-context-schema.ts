import { z } from "zod";
import { modelSelectionSchema } from "@lcode/shared";

export const selectionContextManifestSchema = z.object({
  version: z.literal(1),
  modelSelection: modelSelectionSchema.optional(),
  sourceSessionId: z.string(),
  messages: z.array(
    z.object({
      id: z.string(),
      info: z.string(),
      parts: z.array(z.object({ id: z.string(), blob: z.string() })),
    }),
  ),
});
export type SelectionContextManifest = z.infer<typeof selectionContextManifestSchema>;
