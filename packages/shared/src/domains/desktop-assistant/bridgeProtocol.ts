import {
  DESKTOP_ASSISTANT_BRIDGE_PROTOCOL,
  DESKTOP_ASSISTANT_BRIDGE_VERSION,
  DESKTOP_ASSISTANT_MAX_AUDIO_FRAME_BYTES,
  DESKTOP_ASSISTANT_MAX_AUDIO_FRAMES,
  DESKTOP_ASSISTANT_MAX_AUDIO_PCM_BYTES,
  DESKTOP_ASSISTANT_MAX_CONTROL_FRAME_BYTES,
  assistantToHostMessageSchema,
  decodeStrictAudioPcmBase64,
  desktopAssistantCapabilitySchema,
  hostToAssistantMessageSchema,
  type AssistantToHostMessage,
  type DesktopAssistantBridgeErrorCode,
  type HostToAssistantMessage,
} from "./bridgeSchemas.js";

export * from "./bridgeSchemas.js";

const ALLOWED_CAPABILITIES = new Set<string>(desktopAssistantCapabilitySchema.options);

export function isPriorityAssistantControlMessage(message: AssistantToHostMessage): boolean {
  return (
    message.type === "assistant.stop" ||
    message.type === "assistant.cancelSubmission" ||
    message.type === "assistant.takeOverComputerUse" ||
    message.type === "assistant.resolveApproval" ||
    message.type === "assistant.dictationCancel"
  );
}

export type BridgeParseResult<T> =
  | { ok: true; message: T }
  | { ok: false; code: DesktopAssistantBridgeErrorCode; message: string };

function classifyPrecheckError(
  raw: Record<string, unknown>,
  rawBytes: number,
): BridgeParseResult<never> | null {
  const type = raw.type;
  if (type === "assistant.hello" || type === "host.helloAck") {
    if (
      raw.protocol !== DESKTOP_ASSISTANT_BRIDGE_PROTOCOL ||
      raw.protocolVersion !== DESKTOP_ASSISTANT_BRIDGE_VERSION
    ) {
      return {
        ok: false,
        code: "unsupported_version",
        message: "Unsupported desktop assistant bridge protocol or version",
      };
    }
    if (
      Array.isArray(raw.capabilities) &&
      raw.capabilities.some((cap) => typeof cap !== "string" || !ALLOWED_CAPABILITIES.has(cap))
    ) {
      return {
        ok: false,
        code: "forbidden_capability",
        message: "Desktop assistant requested or advertised a forbidden capability",
      };
    }
  }
  if (type === "assistant.dictationAudio") {
    if (rawBytes > DESKTOP_ASSISTANT_MAX_AUDIO_FRAME_BYTES) {
      return {
        ok: false,
        code: "frame_too_large",
        message: "Audio frame exceeded 8 KiB wire limit",
      };
    }
    if (typeof raw.seq === "number" && raw.seq >= DESKTOP_ASSISTANT_MAX_AUDIO_FRAMES) {
      return {
        ok: false,
        code: "audio_limit_exceeded",
        message: "Audio frame sequence exceeded 120s dictation limit",
      };
    }
    if (typeof raw.pcmBase64 === "string") {
      const decoded = decodeStrictAudioPcmBase64(raw.pcmBase64);
      if (decoded && decoded.length > DESKTOP_ASSISTANT_MAX_AUDIO_PCM_BYTES) {
        return {
          ok: false,
          code: "audio_limit_exceeded",
          message: "Audio PCM payload exceeded 3200-byte limit",
        };
      }
    }
  }
  return null;
}

export function parseAssistantBridgeLine(
  rawLine: string,
  direction: "assistantToHost",
): BridgeParseResult<AssistantToHostMessage>;
export function parseAssistantBridgeLine(
  rawLine: string,
  direction: "hostToAssistant",
): BridgeParseResult<HostToAssistantMessage>;
export function parseAssistantBridgeLine(
  rawLine: string,
  direction: "assistantToHost" | "hostToAssistant",
): BridgeParseResult<AssistantToHostMessage | HostToAssistantMessage> {
  if (!rawLine || rawLine.includes("\n") || rawLine.includes("\r")) {
    return {
      ok: false,
      code: "invalid_frame",
      message: "Bridge frame must be a single NDJSON line",
    };
  }
  const rawBytes = Buffer.byteLength(rawLine, "utf8");
  if (rawBytes > DESKTOP_ASSISTANT_MAX_CONTROL_FRAME_BYTES) {
    return { ok: false, code: "frame_too_large", message: "Bridge frame exceeded 64 KiB limit" };
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawLine);
  } catch (_invalidJson) {
    // 非法 JSON 在协议边界直接 fail-closed，不泄漏原始内容。
    void _invalidJson;
    return { ok: false, code: "invalid_frame", message: "Bridge frame is not valid JSON" };
  }
  if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
    return { ok: false, code: "invalid_frame", message: "Bridge frame must be a JSON object" };
  }
  const precheck = classifyPrecheckError(parsedJson as Record<string, unknown>, rawBytes);
  if (precheck) return precheck;
  const schema =
    direction === "assistantToHost" ? assistantToHostMessageSchema : hostToAssistantMessageSchema;
  const result = schema.safeParse(parsedJson);
  if (!result.success) {
    return {
      ok: false,
      code: "invalid_frame",
      message: result.error.issues[0]?.message ?? "Bridge frame schema validation failed",
    };
  }
  return { ok: true, message: result.data };
}
