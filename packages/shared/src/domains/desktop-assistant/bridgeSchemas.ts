import { z } from "zod";
import { cuaTakeoverPhaseSchema } from "../../lcode-protocol-v4/cuaTakeover.js";
import {
  assistantBoundsCommittedSchema,
  assistantResolveApprovalSchema,
  assistantSelectModelSchema,
  assistantTargetPreviewRequestSchema,
  desktopAssistantModelOptionSchema,
  desktopAssistantPrefsSummarySchema,
  desktopAssistantSelectedModelSchema,
  desktopAssistantThemeTokensSchema,
  hostModelCatalogPageSchema,
  hostBoundsUpdatedSchema,
  hostOverlayEventSchema,
  hostShortcutActionSchema,
  hostTargetPreviewSchema,
} from "./bridgeP2Schemas.js";
export * from "./bridgeP2Schemas.js";

export const DESKTOP_ASSISTANT_BRIDGE_PROTOCOL = "lcode-dive-bridge" as const;
export const DESKTOP_ASSISTANT_BRIDGE_VERSION = 1 as const;
export const DESKTOP_ASSISTANT_MAX_CONTROL_FRAME_BYTES = 64 * 1024;
export const DESKTOP_ASSISTANT_MAX_AUDIO_FRAME_BYTES = 8 * 1024;
export const DESKTOP_ASSISTANT_MAX_AUDIO_PCM_BYTES = 3_200;
export const DESKTOP_ASSISTANT_MAX_AUDIO_FRAMES = 1_200;
export const DESKTOP_ASSISTANT_MAX_SUBMIT_TEXT_CHARS = 32_768;

const nonEmptyIdSchema = z.string().trim().min(1).max(256);
const displayNameSchema = z.string().trim().min(1).max(256);
const summaryTextSchema = z.string().trim().min(1).max(1_024);
const progressPreviewSchema = z.string().trim().min(1).max(512);
const nonNegIntSchema = z.number().int().nonnegative();
const posIntSchema = z.number().int().positive();

export const desktopAssistantModeSchema = z.enum(["auto", "ask", "look", "act"]);
export type DesktopAssistantMode = z.infer<typeof desktopAssistantModeSchema>;

export const desktopAssistantCapabilitySchema = z.enum([
  "draft",
  "progress",
  "voiceCapture",
  "takeover",
  "pointerReadOnly",
]);
export type DesktopAssistantCapability = z.infer<typeof desktopAssistantCapabilitySchema>;

export const desktopAssistantNavDestinationSchema = z.enum([
  "session",
  "approval",
  "settings.assistant",
  "settings.voice",
  "settings.computerUse",
  "settings.providers",
  "settings.shortcuts",
]);
export type DesktopAssistantNavDestination = z.infer<typeof desktopAssistantNavDestinationSchema>;

export const desktopAssistantBridgeErrorCodeSchema = z.enum([
  "unsupported_version",
  "invalid_frame",
  "frame_too_large",
  "handshake_required",
  "binding_mismatch",
  "stale_generation",
  "duplicate_request",
  "forbidden_capability",
  "audio_limit_exceeded",
  "mode_not_allowed",
  "local_only",
  "busy",
]);
export type DesktopAssistantBridgeErrorCode = z.infer<typeof desktopAssistantBridgeErrorCodeSchema>;

export const desktopAssistantModeCapabilitiesSchema = z
  .object({ ask: z.boolean(), look: z.boolean(), act: z.boolean() })
  .strict();
export type DesktopAssistantModeCapabilities = z.infer<
  typeof desktopAssistantModeCapabilitiesSchema
>;

export const desktopAssistantBindingSummarySchema = z
  .object({
    bindingId: nonEmptyIdSchema,
    bindingGeneration: nonNegIntSchema,
    modeCapabilities: desktopAssistantModeCapabilitiesSchema,
  })
  .strict();
export type DesktopAssistantBindingSummary = z.infer<typeof desktopAssistantBindingSummarySchema>;

const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

export function decodeStrictAudioPcmBase64(value: string): Uint8Array | null {
  if (!value || value.length % 4 !== 0 || !STRICT_BASE64_RE.test(value)) return null;
  const decoded = Buffer.from(value, "base64");
  return decoded.length > 0 ? decoded : null;
}

const bindingHeaderShape = {
  bindingId: nonEmptyIdSchema,
  bindingGeneration: nonNegIntSchema,
} as const;

export const assistantToHostMessageSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("assistant.hello"),
      protocol: z.literal(DESKTOP_ASSISTANT_BRIDGE_PROTOCOL),
      protocolVersion: z.literal(DESKTOP_ASSISTANT_BRIDGE_VERSION),
      assistantVersion: z.string().trim().min(1).max(64),
      pid: posIntSchema,
      nonce: nonEmptyIdSchema,
      capabilities: z.array(desktopAssistantCapabilitySchema).max(16),
    })
    .strict(),
  z.strictObject({
    type: z.literal("assistant.resyncRequest"),
    ...bindingHeaderShape,
    lastProgressSeq: nonNegIntSchema,
  }),
  z
    .object({
      type: z.literal("assistant.submit"),
      requestId: nonEmptyIdSchema,
      ...bindingHeaderShape,
      draftVersion: nonNegIntSchema,
      text: z.string().min(1).max(DESKTOP_ASSISTANT_MAX_SUBMIT_TEXT_CHARS),
      mode: desktopAssistantModeSchema,
      targetRef: z.object({ refId: nonEmptyIdSchema }).strict().optional(),
      autoResolveTarget: z.boolean().optional(),
      pointerRequested: z.boolean().optional(),
    })
    .strict(),
  z.strictObject({
    type: z.literal("assistant.navigate"),
    requestId: nonEmptyIdSchema,
    ...bindingHeaderShape,
    destination: desktopAssistantNavDestinationSchema,
  }),
  z.strictObject({
    type: z.literal("assistant.resetSession"),
    requestId: nonEmptyIdSchema,
    ...bindingHeaderShape,
  }),
  z
    .object({
      type: z.literal("assistant.dictationStart"),
      requestId: nonEmptyIdSchema,
      ...bindingHeaderShape,
      attemptId: nonEmptyIdSchema,
      targetKey: z.string().trim().min(1).max(1_024),
      continuous: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("assistant.dictationAudio"),
      ...bindingHeaderShape,
      attemptId: nonEmptyIdSchema,
      seq: z
        .number()
        .int()
        .min(0)
        .max(DESKTOP_ASSISTANT_MAX_AUDIO_FRAMES - 1),
      pcmBase64: z.string().min(4).max(4_400),
    })
    .strict()
    .superRefine((frame, ctx) => {
      const bytes = decodeStrictAudioPcmBase64(frame.pcmBase64);
      if (!bytes) {
        ctx.addIssue({ code: "custom", path: ["pcmBase64"], message: "Invalid PCM base64" });
      } else if (bytes.length > DESKTOP_ASSISTANT_MAX_AUDIO_PCM_BYTES) {
        ctx.addIssue({
          code: "custom",
          path: ["pcmBase64"],
          message: "PCM frame exceeds 3200 bytes",
        });
      } else if (bytes.length % 2 !== 0) {
        ctx.addIssue({
          code: "custom",
          path: ["pcmBase64"],
          message: "PCM s16le byte count must be even",
        });
      }
    }),
  z.strictObject({
    type: z.literal("assistant.dictationFinish"),
    requestId: nonEmptyIdSchema,
    ...bindingHeaderShape,
    attemptId: nonEmptyIdSchema,
  }),
  z.strictObject({
    type: z.literal("assistant.dictationCancel"),
    requestId: nonEmptyIdSchema,
    ...bindingHeaderShape,
    attemptId: nonEmptyIdSchema,
  }),
  z.strictObject({
    type: z.literal("assistant.cancelSubmission"),
    requestId: nonEmptyIdSchema,
    ...bindingHeaderShape,
    expectedSubmitRequestId: nonEmptyIdSchema,
  }),
  z.strictObject({
    type: z.literal("assistant.stop"),
    requestId: nonEmptyIdSchema,
    ...bindingHeaderShape,
    expectedForegroundExecutionId: nonEmptyIdSchema,
  }),
  z.strictObject({
    type: z.literal("assistant.takeOverComputerUse"),
    requestId: nonEmptyIdSchema,
    ...bindingHeaderShape,
    expectedTurnId: nonEmptyIdSchema,
  }),
  assistantTargetPreviewRequestSchema,
  assistantResolveApprovalSchema,
  assistantSelectModelSchema,
  assistantBoundsCommittedSchema,
  z
    .object({
      type: z.literal("assistant.error"),
      requestId: nonEmptyIdSchema.optional(),
      code: desktopAssistantBridgeErrorCodeSchema,
      message: summaryTextSchema,
    })
    .strict(),
]);
export type AssistantToHostMessage = z.infer<typeof assistantToHostMessageSchema>;

export const hostToAssistantMessageSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("host.helloAck"),
      protocol: z.literal(DESKTOP_ASSISTANT_BRIDGE_PROTOCOL),
      protocolVersion: z.literal(DESKTOP_ASSISTANT_BRIDGE_VERSION),
      accepted: z.boolean(),
      errorCode: desktopAssistantBridgeErrorCodeSchema.optional(),
      capabilities: z.array(desktopAssistantCapabilitySchema).max(16),
      binding: desktopAssistantBindingSummarySchema.nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal("host.bindingUpdated"),
      ...bindingHeaderShape,
      state: z.enum(["bound", "invalidated"]),
      reason: summaryTextSchema.optional(),
      workspaceDisplayName: displayNameSchema.optional(),
      sessionDisplayName: displayNameSchema.optional(),
      modeCapabilities: desktopAssistantModeCapabilitiesSchema,
    })
    .strict(),
  hostModelCatalogPageSchema,
  z
    .object({
      type: z.literal("host.configSummary"),
      ...bindingHeaderShape,
      configRevision: nonNegIntSchema,
      theme: z.enum(["light", "dark", "system"]),
      themeTokens: desktopAssistantThemeTokensSchema.optional(),
      locale: z.enum(["zh-CN", "en-US"]),
      modelDisplayName: displayNameSchema.optional(),
      defaultModelDisplayName: displayNameSchema.optional(),
      selectedModel: desktopAssistantSelectedModelSchema.optional(),
      modelOptions: z.array(desktopAssistantModelOptionSchema).max(48).optional(),
      voiceSummary: z
        .object({
          enabled: z.boolean(),
          available: z.boolean(),
          primaryChannelLabel: displayNameSchema.optional(),
          fallbackCount: nonNegIntSchema,
        })
        .strict(),
      computerUseSummary: z
        .object({
          enabled: z.boolean(),
          helperCompatible: z.boolean(),
          permissionsReady: z.boolean(),
        })
        .strict(),
      modeCapabilities: desktopAssistantModeCapabilitiesSchema,
      assistantPrefs: desktopAssistantPrefsSummarySchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("host.progress"),
      ...bindingHeaderShape,
      progressSeq: posIntSchema,
      phase: z.enum([
        "idle",
        "running",
        "waitingApproval",
        "completed",
        "error",
        "disconnected",
        "unknown",
      ]),
      stepSummary: summaryTextSchema.optional(),
      planSummary: progressPreviewSchema.optional(),
      toolSummary: progressPreviewSchema.optional(),
      replySummary: progressPreviewSchema.optional(),
      replyFull: z.string().trim().min(1).max(8_192).optional(),
      targetAppDisplayName: displayNameSchema.optional(),
      activeForegroundExecutionId: nonEmptyIdSchema.optional(),
      cuaTurn: z
        .object({ turnId: nonEmptyIdSchema, toolCallId: nonEmptyIdSchema })
        .strict()
        .optional(),
      takeoverState: z
        .object({
          turnId: nonEmptyIdSchema,
          state: cuaTakeoverPhaseSchema,
          seq: posIntSchema,
          reasonCode: nonEmptyIdSchema.optional(),
        })
        .strict()
        .optional(),
      pendingApproval: z
        .object({
          interactionId: nonEmptyIdSchema,
          summary: summaryTextSchema,
          scopeDisplayName: displayNameSchema,
          allowOnceOptionId: nonEmptyIdSchema.optional(),
          denyOptionId: nonEmptyIdSchema.optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("host.submitAck"),
      requestId: nonEmptyIdSchema,
      ...bindingHeaderShape,
      status: z.enum(["accepted", "duplicate", "rejected", "unknown"]),
      reasonCode: nonEmptyIdSchema.optional(),
      commandId: nonEmptyIdSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("host.navigateAck"),
      requestId: nonEmptyIdSchema,
      accepted: z.boolean(),
      reasonCode: nonEmptyIdSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("host.dictationEvent"),
      ...bindingHeaderShape,
      attemptId: nonEmptyIdSchema,
      channelGeneration: nonNegIntSchema,
      eventSeq: nonNegIntSchema,
      kind: z.enum(["ready", "interim", "fallback", "final", "error", "busy"]),
      text: z.string().max(DESKTOP_ASSISTANT_MAX_SUBMIT_TEXT_CHARS).optional(),
      channelLabel: displayNameSchema.optional(),
      reasonCode: nonEmptyIdSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("host.controlAck"),
      requestId: nonEmptyIdSchema,
      ...bindingHeaderShape,
      controlKind: z.enum([
        "stop",
        "takeOverComputerUse",
        "resolveApproval",
        "resetSession",
        "selectModel",
      ]),
      status: z.enum(["accepted", "duplicate", "rejected", "unconfirmed", "stale"]),
      reasonCode: nonEmptyIdSchema.optional(),
      turnId: nonEmptyIdSchema.optional(),
    })
    .strict(),
  hostTargetPreviewSchema,
  hostShortcutActionSchema,
  hostBoundsUpdatedSchema,
  hostOverlayEventSchema,
  z
    .object({
      type: z.literal("host.shutdown"),
      reason: z.enum(["app_quit", "owner_closed", "binding_invalidated", "protocol_error"]),
    })
    .strict(),
  z
    .object({
      type: z.literal("host.error"),
      requestId: nonEmptyIdSchema.optional(),
      code: desktopAssistantBridgeErrorCodeSchema,
      message: summaryTextSchema,
    })
    .strict(),
]);
export type HostToAssistantMessage = z.infer<typeof hostToAssistantMessageSchema>;
