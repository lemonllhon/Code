import { z } from "zod";

export const desktopAssistantWindowBoundsSchema = z
  .object({
    x: z.number().int().min(-32_768).max(32_768),
    y: z.number().int().min(-32_768).max(32_768),
    width: z.number().int().min(160).max(1_600),
    height: z.number().int().min(32).max(1_200),
    displayId: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
export type DesktopAssistantWindowBounds = z.infer<typeof desktopAssistantWindowBoundsSchema>;

export const desktopAssistantDegradationReasonSchema = z.enum([
  "native_window_unavailable",
  "wayland_pointer_restricted",
  "wayland_positioning_restricted",
  "screen_recording_denied",
  "accessibility_denied",
  "helper_legacy_incompatible",
  "shortcut_conflict",
  "component_missing",
  "component_incompatible",
  "push_to_talk_degraded_to_toggle",
]);
export type DesktopAssistantDegradationReason = z.infer<
  typeof desktopAssistantDegradationReasonSchema
>;

export const desktopAssistantPlatformCapabilitiesSchema = z
  .object({
    platform: z.enum(["win32", "darwin", "linux", "other"]),
    arch: z.string().trim().min(1).max(32),
    displayServer: z.enum(["win32", "cocoa", "x11", "wayland", "unknown"]),
    nativeWindowSupported: z.boolean(),
    alwaysOnTopSupported: z.boolean(),
    pointerReadOnlySupported: z.boolean(),
    pushToTalkMode: z.enum(["clickToToggle", "pushToTalk"]),
    degradationReasons: z.array(desktopAssistantDegradationReasonSchema).max(16),
  })
  .strict();
export type DesktopAssistantPlatformCapabilities = z.infer<
  typeof desktopAssistantPlatformCapabilitiesSchema
>;

export const desktopAssistantComponentLifecycleSchema = z
  .object({
    installedVersion: z.string().max(64).nullable(),
    previousVersion: z.string().max(64).nullable(),
    rollbackAvailable: z.boolean(),
    pendingUpgradeVersion: z.string().max(64).nullable(),
    deferredWhileBusy: z.boolean(),
    binarySizeBytes: z.number().int().nonnegative().optional(),
    lastAction: z.enum(["install", "repair", "rollback", "deferred", "check"]).optional(),
    lastActionAt: z.number().int().nonnegative().optional(),
  })
  .strict();
export type DesktopAssistantComponentLifecycle = z.infer<
  typeof desktopAssistantComponentLifecycleSchema
>;

export const desktopAssistantComponentManageRequestSchema = z
  .object({
    action: z.enum(["install", "repair", "rollback"]),
    packagePath: z.string().trim().min(1).max(2_048).optional(),
    expectedSha256: z
      .string()
      .trim()
      .regex(/^[a-fA-F0-9]{64}$/u)
      .optional(),
    version: z.string().trim().min(1).max(64).optional(),
  })
  .strict();
export type DesktopAssistantComponentManageRequest = z.infer<
  typeof desktopAssistantComponentManageRequestSchema
>;

export const desktopAssistantLatencyMetricsSchema = z
  .object({
    coldLaunchMs: z.number().int().nonnegative().optional(),
    warmLaunchMs: z.number().int().nonnegative().optional(),
    lastDictationFinalizeMs: z.number().int().nonnegative().optional(),
    lastTakeoverReceiptMs: z.number().int().nonnegative().optional(),
    assistantRssBytes: z.number().int().nonnegative().optional(),
    unknownOutcomeCount: z.number().int().nonnegative(),
    timeoutCount: z.number().int().nonnegative(),
  })
  .strict();
export type DesktopAssistantLatencyMetrics = z.infer<typeof desktopAssistantLatencyMetricsSchema>;
