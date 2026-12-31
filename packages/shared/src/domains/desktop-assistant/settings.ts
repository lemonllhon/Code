import { z } from "zod";
import { cuaTakeoverPhaseSchema } from "../../lcode-protocol-v4/cuaTakeover.js";
import { desktopAssistantNavDestinationSchema } from "./bridgeSchemas.js";
import {
  desktopAssistantComponentLifecycleSchema,
  desktopAssistantComponentManageRequestSchema,
  desktopAssistantLatencyMetricsSchema,
  desktopAssistantPlatformCapabilitiesSchema,
  desktopAssistantWindowBoundsSchema,
} from "./p3DeliverySchemas.js";

export * from "./p3DeliverySchemas.js";

export const desktopAssistantPlacementSchema = z.enum(["top", "bottom", "floating"]);
export type DesktopAssistantPlacement = z.infer<typeof desktopAssistantPlacementSchema>;

export const desktopAssistantProgressDetailSchema = z.enum(["compact", "detailed"]);
export type DesktopAssistantProgressDetail = z.infer<typeof desktopAssistantProgressDetailSchema>;

export const desktopAssistantSettingsSchema = z
  .object({
    enabled: z.boolean().default(true),
    showSidebarEntry: z.boolean().default(true),
    placement: desktopAssistantPlacementSchema.default("top"),
    alwaysOnTop: z.boolean().default(true),
    progressDetail: desktopAssistantProgressDetailSchema.default("compact"),
    voiceAutoSubmit: z.boolean().default(true),
    smoothActionMode: z.boolean().default(true),
    vadSilenceAutoStop: z.boolean().default(true),
    overlayEnabled: z.boolean().default(true),
    bounds: desktopAssistantWindowBoundsSchema.optional(),
  })
  .strict();

export type DesktopAssistantSettings = z.infer<typeof desktopAssistantSettingsSchema>;

export const desktopAssistantSettingsPatchSchema = desktopAssistantSettingsSchema.partial();
export type DesktopAssistantSettingsPatch = z.infer<typeof desktopAssistantSettingsPatchSchema>;

export const DEFAULT_DESKTOP_ASSISTANT_SETTINGS: DesktopAssistantSettings = {
  enabled: true,
  showSidebarEntry: true,
  placement: "top",
  alwaysOnTop: true,
  progressDetail: "compact",
  voiceAutoSubmit: true,
  smoothActionMode: true,
  vadSilenceAutoStop: true,
  overlayEnabled: true,
};

export function resolveDesktopAssistantSettings(
  settings?: Partial<DesktopAssistantSettings> | null,
): DesktopAssistantSettings {
  return {
    enabled: settings?.enabled ?? DEFAULT_DESKTOP_ASSISTANT_SETTINGS.enabled,
    showSidebarEntry:
      settings?.showSidebarEntry ?? DEFAULT_DESKTOP_ASSISTANT_SETTINGS.showSidebarEntry,
    placement: settings?.placement ?? DEFAULT_DESKTOP_ASSISTANT_SETTINGS.placement,
    alwaysOnTop: settings?.alwaysOnTop ?? DEFAULT_DESKTOP_ASSISTANT_SETTINGS.alwaysOnTop,
    progressDetail: settings?.progressDetail ?? DEFAULT_DESKTOP_ASSISTANT_SETTINGS.progressDetail,
    voiceAutoSubmit:
      settings?.voiceAutoSubmit ?? DEFAULT_DESKTOP_ASSISTANT_SETTINGS.voiceAutoSubmit,
    smoothActionMode:
      settings?.smoothActionMode ?? DEFAULT_DESKTOP_ASSISTANT_SETTINGS.smoothActionMode,
    vadSilenceAutoStop:
      settings?.vadSilenceAutoStop ?? DEFAULT_DESKTOP_ASSISTANT_SETTINGS.vadSilenceAutoStop,
    overlayEnabled: settings?.overlayEnabled ?? DEFAULT_DESKTOP_ASSISTANT_SETTINGS.overlayEnabled,
    ...(settings?.bounds ? { bounds: settings.bounds } : {}),
  };
}

export const desktopAssistantComponentStateSchema = z.enum([
  "ready",
  "missing",
  "incompatible",
  "error",
]);
export type DesktopAssistantComponentState = z.infer<typeof desktopAssistantComponentStateSchema>;

export const desktopAssistantComponentStatusSchema = z
  .object({
    state: desktopAssistantComponentStateSchema,
    version: z.string().nullable(),
    protocolVersion: z.number().int().nullable(),
    expectedProtocolVersion: z.literal(1),
    binarySource: z.enum(["bundled", "managed", "workspace-build", "override", "none"]),
    offlineReady: z.boolean(),
    hasExecutor: z.boolean(),
    checkedAt: z.number().int().nonnegative(),
    errorCode: z.string().optional(),
    errorMessage: z.string().optional(),
  })
  .strict();
export type DesktopAssistantComponentStatus = z.infer<typeof desktopAssistantComponentStatusSchema>;

/** 诊断条目严格限制为错误分类、耗时与版本；禁止写入转写正文、提示词、密钥或窗口内容。 */
export const desktopAssistantDiagnosticEntrySchema = z
  .object({
    timestamp: z.number().int().nonnegative(),
    category: z.enum(["component", "launch", "bridge", "dictation", "takeover", "lifecycle"]),
    code: z.string().min(1).max(128),
    durationMs: z.number().int().nonnegative().optional(),
    version: z.string().max(64).optional(),
  })
  .strict();
export type DesktopAssistantDiagnosticEntry = z.infer<typeof desktopAssistantDiagnosticEntrySchema>;

export const localAudioLeaseHolderSchema = z
  .object({
    ownerKind: z.enum(["main-window", "assistant"]),
    ownerId: z.string().min(1).max(128),
  })
  .strict();
export type LocalAudioLeaseHolder = z.infer<typeof localAudioLeaseHolderSchema>;

export const desktopAssistantRuntimeSnapshotSchema = z
  .object({
    status: z.enum(["stopped", "starting", "running", "error"]),
    pid: z.number().int().positive().nullable(),
    ownerWindowId: z.number().int().nullable(),
    bindingId: z.string().nullable(),
    bindingGeneration: z.number().int().nonnegative(),
    workspaceDisplayName: z.string().max(256).optional(),
    sessionDisplayName: z.string().max(256).optional(),
    activeCuaTurnId: z.string().nullable().optional(),
    takeoverState: cuaTakeoverPhaseSchema.nullable().optional(),
    pendingApprovalInteractionId: z.string().nullable().optional(),
    shortcutsStatus: z
      .object({
        summonRegistered: z.boolean(),
        voiceRegistered: z.boolean(),
        takeoverRegistered: z.boolean(),
      })
      .strict()
      .optional(),
    audioLeaseHolder: localAudioLeaseHolderSchema.nullable(),
    component: desktopAssistantComponentStatusSchema,
    platformCapabilities: desktopAssistantPlatformCapabilitiesSchema.optional(),
    componentLifecycle: desktopAssistantComponentLifecycleSchema.optional(),
    metrics: desktopAssistantLatencyMetricsSchema.optional(),
    boundsRecovered: z.boolean().optional(),
    diagnostics: z.array(desktopAssistantDiagnosticEntrySchema).max(32),
  })
  .strict();
export type DesktopAssistantRuntimeSnapshot = z.infer<typeof desktopAssistantRuntimeSnapshotSchema>;

export const desktopAssistantComponentManageResultSchema = z
  .object({
    ok: z.boolean(),
    status: z.enum(["applied", "deferred_busy", "rolled_back", "failed"]),
    reasonCode: z.string().max(128).optional(),
    errorMessage: z.string().max(512).optional(),
    snapshot: desktopAssistantRuntimeSnapshotSchema.optional(),
  })
  .strict();
export type DesktopAssistantComponentManageResult = z.infer<
  typeof desktopAssistantComponentManageResultSchema
>;
export { desktopAssistantComponentManageRequestSchema };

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

export const desktopAssistantWindowContextSchema = z
  .object({
    workspacePath: z.string().max(2_048).optional(),
    workspaceIdentity: z.string().max(2_048).optional(),
    remoteSessionId: z.string().max(256).optional(),
    workspaceDisplayName: z.string().max(256).optional(),
    sessionId: z.string().max(256).optional(),
    sessionDisplayName: z.string().max(256).optional(),
    modelDisplayName: z.string().max(256).optional(),
    theme: z.enum(["light", "dark", "system"]).optional(),
    themeTokens: desktopAssistantThemeTokensSchema.optional(),
    locale: z.enum(["zh-CN", "en-US"]).optional(),
  })
  .strict();
export type DesktopAssistantWindowContext = z.infer<typeof desktopAssistantWindowContextSchema>;

export const desktopAssistantOpenRequestSchema = desktopAssistantWindowContextSchema.extend({
  /** 仅用于测试或显式无头场景覆盖；默认桌面唤起原生小窗。 */
  headless: z.boolean().optional(),
});
export type DesktopAssistantOpenRequest = z.infer<typeof desktopAssistantOpenRequestSchema>;

export const desktopAssistantOpenResultSchema = z
  .object({
    ok: z.boolean(),
    reused: z.boolean().optional(),
    errorCode: z
      .enum([
        "disabled",
        "local_only",
        "component_missing",
        "component_incompatible",
        "window_not_found",
        "host_unavailable",
        "launch_failed",
      ])
      .optional(),
    errorMessage: z.string().max(512).optional(),
    snapshot: desktopAssistantRuntimeSnapshotSchema.optional(),
  })
  .strict();
export type DesktopAssistantOpenResult = z.infer<typeof desktopAssistantOpenResultSchema>;

export const desktopAssistantNavigationEventSchema = z
  .object({
    destination: desktopAssistantNavDestinationSchema,
    workspacePath: z.string().max(2_048).optional(),
    sessionId: z.string().max(256).optional(),
    interactionId: z.string().max(256).optional(),
  })
  .strict();
export type DesktopAssistantNavigationEvent = z.infer<typeof desktopAssistantNavigationEventSchema>;

export const localAudioCaptureLeaseAcquireRequestSchema = z
  .object({
    leaseId: z.string().trim().min(1).max(128),
    attemptId: z.string().trim().min(1).max(128),
  })
  .strict();
export type LocalAudioCaptureLeaseAcquireRequest = z.infer<
  typeof localAudioCaptureLeaseAcquireRequestSchema
>;

export const localAudioCaptureLeaseAcquireResultSchema = z
  .object({
    granted: z.boolean(),
    holder: localAudioLeaseHolderSchema.optional(),
  })
  .strict();
export type LocalAudioCaptureLeaseAcquireResult = z.infer<
  typeof localAudioCaptureLeaseAcquireResultSchema
>;

export const localAudioCaptureLeaseReleaseRequestSchema = z
  .object({
    leaseId: z.string().trim().min(1).max(128),
  })
  .strict();
export type LocalAudioCaptureLeaseReleaseRequest = z.infer<
  typeof localAudioCaptureLeaseReleaseRequestSchema
>;
