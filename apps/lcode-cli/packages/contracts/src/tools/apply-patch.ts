// ============================================================
// ApplyPatch Tool - Multi-File Atomic Patch Contract
// ============================================================

import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";
import { ToolExecutionTelemetrySchema } from "./performance.js";

export const APPLY_PATCH_TOOL_NAME = "ApplyPatch" as const;

const applyPatchDiffHunkSchema = z
  .object({
    oldStart: z.number().int(),
    oldLines: z.number().int(),
    newStart: z.number().int(),
    newLines: z.number().int(),
    lines: z.array(z.string()),
  })
  .strict();

export const ApplyPatchInputObjectSchema = z
  .object({
    patch: z
      .string()
      .min(1)
      .describe(
        "Patch body delimited by `*** Begin Patch` and `*** End Patch`, containing `*** Add File:`, `*** Update File:` (optional `*** Move to:`), and `*** Delete File:` sections.",
      ),
    projectMemberId: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("Optional multi-folder project member ID owning the patched files."),
  })
  .strict();

export const ApplyPatchInputSchema = ApplyPatchInputObjectSchema;
export type ApplyPatchInput = z.infer<typeof ApplyPatchInputSchema>;
export const ApplyPatchInputJsonSchema = toToolJsonSchema(ApplyPatchInputObjectSchema);

export const ApplyPatchFileChangeSchema = z
  .object({
    kind: z.enum(["add", "update", "move", "delete"]),
    filePath: z.string().min(1),
    movedFrom: z.string().min(1).optional(),
    originalFile: z.string().nullable(),
    content: z.string().nullable(),
    structuredPatch: z.array(applyPatchDiffHunkSchema),
  })
  .strict();

export type ApplyPatchFileChange = z.infer<typeof ApplyPatchFileChangeSchema>;

export const ApplyPatchOutputObjectSchema = z
  .object({
    appliedOperations: z.number().int().positive(),
    files: z.array(ApplyPatchFileChangeSchema).min(1),
    telemetry: ToolExecutionTelemetrySchema.optional(),
  })
  .strict();

export const ApplyPatchOutputSchema = ApplyPatchOutputObjectSchema;
export type ApplyPatchOutput = z.infer<typeof ApplyPatchOutputSchema>;
export const ApplyPatchOutputJsonSchema = toToolJsonSchema(ApplyPatchOutputObjectSchema);
