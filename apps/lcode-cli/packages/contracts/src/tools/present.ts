// ============================================================
// Present Tool - Explicit Final Deliverable Declaration
// ============================================================

import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";

export const PRESENT_TOOL_NAME = "Present" as const;
export const PRESENT_MAX_FILES = 8;
export const PRESENT_DISPLAY_MAX_PATH_CHARS = 32_768;
export const PRESENT_DISPLAY_MAX_TITLE_CHARS = 160;
export const PRESENT_DISPLAY_MAX_DESCRIPTION_CHARS = 320;
export const PRESENT_DISPLAY_MAX_MEMBER_ID_CHARS = 256;

export const PresentFileInputSchema = z
  .object({
    file_path: z
      .string()
      .min(1)
      .describe(
        "Path to an existing regular file to present as a deliverable (absolute or relative to the active working directory).",
      ),
    title: z
      .string()
      .trim()
      .min(1)
      .max(PRESENT_DISPLAY_MAX_TITLE_CHARS)
      .optional()
      .describe("Optional short human-readable title shown on the deliverable preview card."),
    description: z
      .string()
      .trim()
      .min(1)
      .max(PRESENT_DISPLAY_MAX_DESCRIPTION_CHARS)
      .optional()
      .describe("Optional brief subtitle/description shown on the deliverable preview card."),
    projectMemberId: z
      .string()
      .trim()
      .min(1)
      .max(PRESENT_DISPLAY_MAX_MEMBER_ID_CHARS)
      .optional()
      .describe("Optional multi-folder project member ID owning this file."),
  })
  .strict();

export const PresentInputObjectSchema = z
  .object({
    files: z
      .array(PresentFileInputSchema)
      .min(1)
      .max(PRESENT_MAX_FILES)
      .describe(
        `List of 1 to ${PRESENT_MAX_FILES} final deliverable files to surface directly in the user's conversation preview cards.`,
      ),
    projectMemberId: z
      .string()
      .trim()
      .min(1)
      .max(PRESENT_DISPLAY_MAX_MEMBER_ID_CHARS)
      .optional()
      .describe("Optional default project member ID when all files belong to the same member."),
  })
  .strict();

export const PresentInputSchema = PresentInputObjectSchema;
export type PresentInput = z.infer<typeof PresentInputSchema>;
export const PresentInputJsonSchema = toToolJsonSchema(PresentInputObjectSchema);

export const PresentFileOutputSchema = z
  .object({
    file_path: z.string().min(1),
    size_bytes: z.number().int().nonnegative(),
    title: z.string().min(1).max(PRESENT_DISPLAY_MAX_TITLE_CHARS).optional(),
    description: z.string().min(1).max(PRESENT_DISPLAY_MAX_DESCRIPTION_CHARS).optional(),
    projectMemberId: z.string().min(1).max(PRESENT_DISPLAY_MAX_MEMBER_ID_CHARS).optional(),
  })
  .strict();

export const PresentOutputObjectSchema = z
  .object({
    files: z.array(PresentFileOutputSchema).min(1).max(PRESENT_MAX_FILES),
  })
  .strict();

export const PresentOutputSchema = PresentOutputObjectSchema;
export type PresentOutput = z.infer<typeof PresentOutputSchema>;
export const PresentOutputJsonSchema = toToolJsonSchema(PresentOutputObjectSchema);

export const presentDeliverableDisplayFileSchema = z
  .object({
    path: z.string().min(1).max(PRESENT_DISPLAY_MAX_PATH_CHARS),
    sizeBytes: z.number().int().nonnegative(),
    title: z.string().min(1).max(PRESENT_DISPLAY_MAX_TITLE_CHARS).optional(),
    description: z.string().min(1).max(PRESENT_DISPLAY_MAX_DESCRIPTION_CHARS).optional(),
    projectMemberId: z.string().min(1).max(PRESENT_DISPLAY_MAX_MEMBER_ID_CHARS).optional(),
  })
  .strict();

export const presentDeliverablesToolResultDisplayPayloadSchema = z
  .object({
    kind: z.literal("present_deliverables"),
    files: z.array(presentDeliverableDisplayFileSchema).min(1).max(PRESENT_MAX_FILES),
  })
  .strict();

export type PresentDeliverablesToolResultDisplayPayload = z.infer<
  typeof presentDeliverablesToolResultDisplayPayloadSchema
>;
