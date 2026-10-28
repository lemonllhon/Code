import { z } from "zod";

export const ReadSelectionSchema = z
  .object({
    mode: z.enum(["auto", "full"]),
    reason: z.enum([
      "complete_file",
      "focused_context",
      "unfocused_prefix",
      "adjacent_followup",
      "explicit_full",
    ]),
    endLine: z.number().int().nonnegative(),
    reachedEOF: z.boolean(),
    nextOffset: z.number().int().positive().optional(),
    ioReadCount: z.number().int().nonnegative(),
  })
  .strict();
export type ReadSelection = z.infer<typeof ReadSelectionSchema>;
