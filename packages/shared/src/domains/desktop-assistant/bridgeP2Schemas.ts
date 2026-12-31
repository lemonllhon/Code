import { z } from "zod";

const nonEmptyIdSchema = z.string().trim().min(1).max(256);
const displayNameSchema = z.string().trim().min(1).max(256);
const summaryTextSchema = z.string().trim().min(1).max(1_024);
const nonNegIntSchema = z.number().int().nonnegative();
const posIntSchema = z.number().int().positive();
const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const desktopAssistantThemeTokensSchema = z
  .object({
    bg: hexColorSchema,
    surface: hexColorSchema,
    surfaceHover: hexColorSchema,
    border: hexColorSchema,
    fg: hexColorSchema,
    subtle: hexColorSchema,
    muted: hexColorSchema,
    accent: hexColorSchema,
    btnFg: hexColorSchema,
  })
  .strict();
export type DesktopAssistantThemeTokens = z.infer<typeof desktopAssistantThemeTokensSchema>;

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

export const assistantApprovalDecisionSchema = z.enum(["allowOnce", "deny"]);
export type AssistantApprovalDecision = z.infer<typeof assistantApprovalDecisionSchema>;

/** 灵动岛内联高危确认消息：仅允许单次允许或拒绝，禁止从小窗直接授予永久/全权限。 */
export const assistantResolveApprovalSchema = z
  .object({
    type: z.literal("assistant.resolveApproval"),
    requestId: nonEmptyIdSchema,
    ...bindingHeaderShape,
    interactionId: nonEmptyIdSchema,
    decision: assistantApprovalDecisionSchema,
    optionId: nonEmptyIdSchema.optional(),
  })
  .strict();

export const desktopAssistantPrefsSummarySchema = z
  .object({
    voiceAutoSubmit: z.boolean(),
    smoothActionMode: z.boolean(),
    vadSilenceAutoStop: z.boolean(),
    overlayEnabled: z.boolean(),
  })
  .strict();
export type DesktopAssistantPrefsSummary = z.infer<typeof desktopAssistantPrefsSummarySchema>;

const screenCoordSchema = z.number().int().min(-32_768).max(32_768);
const screenExtentSchema = z.number().int().min(1).max(16_384);
const overlayLabelSchema = z.string().trim().min(1).max(128);
const overlayTtlSchema = z.number().int().min(100).max(30_000);

/** V2 阶段 2 点击穿透屏幕视觉层事件（虚拟光标、点击涟漪、拖动轨迹、高亮框与教学箭头）。 */
export const desktopAssistantOverlayEventPayloadSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("cursorMove"),
      x: screenCoordSchema,
      y: screenCoordSchema,
      label: overlayLabelSchema.optional(),
      durationMs: z.number().int().min(16).max(2_000).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("clickRipple"),
      x: screenCoordSchema,
      y: screenCoordSchema,
      button: z.enum(["left", "right", "middle"]).optional(),
      label: overlayLabelSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("dragPath"),
      fromX: screenCoordSchema,
      fromY: screenCoordSchema,
      toX: screenCoordSchema,
      toY: screenCoordSchema,
      label: overlayLabelSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("highlightBox"),
      id: nonEmptyIdSchema,
      x: screenCoordSchema,
      y: screenCoordSchema,
      width: screenExtentSchema,
      height: screenExtentSchema,
      label: overlayLabelSchema.optional(),
      style: z.enum(["focus", "teach", "warning"]).default("focus"),
      ttlMs: overlayTtlSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("arrowHint"),
      id: nonEmptyIdSchema,
      fromX: screenCoordSchema,
      fromY: screenCoordSchema,
      toX: screenCoordSchema,
      toY: screenCoordSchema,
      label: overlayLabelSchema.optional(),
      ttlMs: overlayTtlSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("clear"),
      id: nonEmptyIdSchema.optional(),
    })
    .strict(),
]);
export type DesktopAssistantOverlayEventPayload = z.infer<
  typeof desktopAssistantOverlayEventPayloadSchema
>;

export const desktopAssistantModelOptionSchema = z
  .object({
    providerId: nonEmptyIdSchema,
    modelId: nonEmptyIdSchema,
    label: displayNameSchema,
    providerName: displayNameSchema,
    supportsVisionInput: z.literal(true).optional(),
  })
  .strict();
export type DesktopAssistantModelOption = z.infer<typeof desktopAssistantModelOptionSchema>;

export const hostModelCatalogPageSchema = z
  .object({
    type: z.literal("host.modelCatalogPage"),
    ...bindingHeaderShape,
    configRevision: nonNegIntSchema,
    offset: nonNegIntSchema.max(65535),
    last: z.boolean(),
    modelOptions: z.array(desktopAssistantModelOptionSchema).min(1).max(48),
  })
  .strict()
  .refine((page) => page.offset + page.modelOptions.length <= 65536, "Model catalog too large");

export const desktopAssistantSelectedModelSchema = z
  .object({
    providerId: nonEmptyIdSchema,
    modelId: nonEmptyIdSchema,
  })
  .strict();
export type DesktopAssistantSelectedModel = z.infer<typeof desktopAssistantSelectedModelSchema>;

export const assistantSelectModelSchema = z
  .object({
    type: z.literal("assistant.selectModel"),
    requestId: nonEmptyIdSchema,
    ...bindingHeaderShape,
    selection: desktopAssistantSelectedModelSchema.nullable(),
  })
  .strict();

export const hostOverlayEventSchema = z
  .object({
    type: z.literal("host.overlayEvent"),
    ...bindingHeaderShape,
    seq: posIntSchema,
    event: desktopAssistantOverlayEventPayloadSchema,
  })
  .strict();
