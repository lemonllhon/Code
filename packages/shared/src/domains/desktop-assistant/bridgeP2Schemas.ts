import { z } from "zod";

const nonEmptyIdSchema = z.string().trim().min(1).max(256);
const displayNameSchema = z.string().trim().min(1).max(256);
const summaryTextSchema = z.string().trim().min(1).max(1_024);
const nonNegIntSchema = z.number().int().nonnegative();
const posIntSchema = z.number().int().positive();

const bindingHeaderShape = {
  bindingId: nonEmptyIdSchema,
  bindingGeneration: nonNegIntSchema,
} as const;

export const desktopAssistantTargetScopeSchema = z.enum(["windowSummary", "pointer"]);
export type DesktopAssistantTargetScope = z.infer<typeof desktopAssistantTargetScopeSchema>;

export const desktopAssistantTargetCandidateSchema = z
  .object({
    pid: posIntSchema,
    windowId: nonNegIntSchema,
    appDisplayName: displayNameSchema,
    windowTitle: displayNameSchema,
    focused: z.boolean(),
  })
  .strict();
export type DesktopAssistantTargetCandidate = z.infer<typeof desktopAssistantTargetCandidateSchema>;

export const desktopAssistantSelectedTargetSchema = z
  .object({
    refId: nonEmptyIdSchema,
    pid: posIntSchema,
    windowId: nonNegIntSchema,
    appDisplayName: displayNameSchema,
    windowTitle: displayNameSchema,
    scope: desktopAssistantTargetScopeSchema,
    scopeSummary: summaryTextSchema,
    dataSentToModelSummary: summaryTextSchema,
    protectedField: z.boolean(),
    expiresAtMs: posIntSchema,
  })
  .strict();
export type DesktopAssistantSelectedTarget = z.infer<typeof desktopAssistantSelectedTargetSchema>;

export const assistantTargetPreviewRequestSchema = z
  .object({
    type: z.literal("assistant.targetPreviewRequest"),
    requestId: nonEmptyIdSchema,
    ...bindingHeaderShape,
    mode: z.enum(["look", "act"]),
    scope: desktopAssistantTargetScopeSchema.optional(),
    selectedWindow: z
      .object({
        pid: posIntSchema,
        windowId: nonNegIntSchema,
      })
      .strict()
      .optional(),
  })
  .strict();

export const hostTargetPreviewStatusSchema = z.enum([
  "ready",
  "protected_field",
  "window_unavailable",
  "target_changed",
  "capability_unavailable",
]);
export type HostTargetPreviewStatus = z.infer<typeof hostTargetPreviewStatusSchema>;

export const hostTargetPreviewSchema = z
  .object({
    type: z.literal("host.targetPreview"),
    requestId: nonEmptyIdSchema,
    ...bindingHeaderShape,
    mode: z.enum(["look", "act"]),
    status: hostTargetPreviewStatusSchema,
    reasonCode: nonEmptyIdSchema.optional(),
    candidates: z.array(desktopAssistantTargetCandidateSchema).max(16),
    selectedTarget: desktopAssistantSelectedTargetSchema.optional(),
  })
  .strict();

export const hostShortcutActionKindSchema = z.enum(["summon", "toggleDictation", "takeover"]);
export type HostShortcutActionKind = z.infer<typeof hostShortcutActionKindSchema>;

export const hostShortcutActionSchema = z
  .object({
    type: z.literal("host.shortcutAction"),
    ...bindingHeaderShape,
    action: hostShortcutActionKindSchema,
    triggerMode: z.enum(["clickToToggle", "pushToTalk"]).optional(),
  })
  .strict();

export const assistantBoundsCommittedSchema = z
  .object({
    type: z.literal("assistant.boundsCommitted"),
    ...bindingHeaderShape,
    x: z.number().int().min(-32_768).max(32_768),
    y: z.number().int().min(-32_768).max(32_768),
    width: z.number().int().min(160).max(1_600),
    height: z.number().int().min(32).max(1_200),
  })
  .strict();

export const hostBoundsUpdatedSchema = z
  .object({
    type: z.literal("host.boundsUpdated"),
    ...bindingHeaderShape,
    x: z.number().int().min(-32_768).max(32_768),
    y: z.number().int().min(-32_768).max(32_768),
    reason: z.enum(["display_removed", "out_of_bounds", "user_reset"]),
  })
  .strict();
