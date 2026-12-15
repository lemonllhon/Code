// ============================================================
// ApplyPatch Tool - Multi-File Atomic Patch Contract
// ============================================================

import { z } from "zod";
import { EditDiagnosticsSchema } from "./edit.js";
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
    semantic: z
      .object({
        operation: z.enum(["previewRename", "codeActions"]),
        file_path: z.string().min(1).max(32768),
        line: z.number().int().positive(),
        character: z.number().int().positive(),
        query: z.string().min(1).max(128),
        digest: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict()
      .optional()
      .describe(
        "Bind an exact LSP preview patch to the original position, new name or action number (query), and preview digest.",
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
    diagnostics: EditDiagnosticsSchema.optional(),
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
