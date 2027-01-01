import type {
  VoiceChannelConfig,
  VoiceChannelDraft,
  VoiceChannelKind,
  VoiceLocalModelEntry,
  VoicePersistedConfig,
  VoicePrioritySummary,
} from "./voiceInputTypes.js";

export const VOICE_INPUT_STORAGE_KEY = "lcode-voice-input-config-v1";
export const VOICE_MAX_RECORDING_SECONDS = 120;
export const VOICE_WARNING_LAST_SECONDS = 10;
export const VOICE_WAVEFORM_BAR_COUNT = 16;

let fallbackIdCounter = 0;

/** 非安全上下文（如局域网 HTTP 手机 Web）下 crypto.randomUUID 可能不可用，必须兜底。 */
export function createVoiceId(prefix: string): string {
  const randomUuid = globalThis.crypto?.randomUUID?.();
  if (randomUuid) return `${prefix}-${randomUuid}`;
  fallbackIdCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}`;
}

/** 规范要求默认没有任何已启用的远程地址。 */
export function createDefaultVoicePersistedConfig(): VoicePersistedConfig {
  return {
    schemaVersion: 1,
    revision: 1,
    channels: [],
  };
}

export function createDefaultLocalModels(): VoiceLocalModelEntry[] {
  return [
    {
      id: "x-asr-480ms-punct-int8",
      name: "X-ASR 480ms-punct-int8",
      engine: "sherpa-onnx",
      languages: "zh-CN / en",
      revision: "480ms-punct-int8",
      compressedSizeMb: 134,
      estimatedDiskMb: 320,
      status: "notDownloaded",
      progress: 0,
      noteKey: "voiceInput.models.xAsrNote",
    },
  ];
}

export function isRemoteVoiceChannel(kind: VoiceChannelKind): boolean {
  return kind === "funasr" || kind === "aiProvider";
}

export function isPaidVoiceChannel(channel: Pick<VoiceChannelConfig, "kind">): boolean {
  return channel.kind === "aiProvider";
}

export type FunAsrUrlValidationError =
  | "required"
  | "invalidUrl"
  | "invalidProtocol"
  | "credentials"
  | "restricted";

function restrictedAddress(url: URL) {
  if (url.search || url.hash) return true;
  if (url.protocol === "wss:" || url.protocol === "https:") return false;
  if (url.hostname === "localhost" || url.hostname === "[::1]") return false;
  return (
    !/^(?:127|10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(url.hostname) ||
    !/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)
  );
}

export function validateFunAsrUrl(raw: string): FunAsrUrlValidationError | null {
  const value = raw.trim();
  if (!value) return "required";
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return "invalidUrl";
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    return "invalidProtocol";
  }
  if (parsed.username || parsed.password || /^[^:]+:\/\/[^/]*@/.test(value)) {
    return "credentials";
  }
  if (/[?#]/.test(value) || restrictedAddress(parsed)) return "restricted";
  if (!parsed.hostname) {
    return "invalidUrl";
  }
  return null;
}

/** Host 会规范化 URL（如补齐根路径斜杠），同址比较遵循相同规则。 */
export function sameFunAsrEndpoint(a?: string, b?: string): boolean {
  return Boolean(
    a && b && !validateFunAsrUrl(a) && !validateFunAsrUrl(b) && new URL(a).href === new URL(b).href,
  );
}

export function validateHttpBaseUrl(
  raw: string,
): "required" | "invalidUrl" | "credentials" | "restricted" | null {
  const value = raw.trim();
  if (!value) return "required";
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return "invalidUrl";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return "invalidUrl";
  }
  if (parsed.username || parsed.password) {
    return "credentials";
  }
  if (restrictedAddress(parsed)) return "restricted";
  if (!parsed.hostname) {
    return "invalidUrl";
  }
  return null;
}

export function isChannelCooldownActive(channel: VoiceChannelConfig, nowMs = Date.now()): boolean {
  if (!channel.probe.cooldownUntil) return false;
  const untilMs = Date.parse(channel.probe.cooldownUntil);
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

export function isChannelProbeFresh(channel: VoiceChannelConfig): boolean {
  return (
    channel.probe.status === "passed" && channel.probe.testedRevision === channel.configRevision
  );
}

/** 筛选当前真正可用于听写的渠道（已启用、远程已授权、当前版本检测通过且未冷却）。 */
export function isChannelReadyForDictation(
  channel: VoiceChannelConfig,
  models: readonly VoiceLocalModelEntry[] = [],
  nowMs = Date.now(),
): boolean {
  if (!channel.enabled) return false;
  if (isRemoteVoiceChannel(channel.kind) && !channel.remoteConsentAccepted) return false;
  if (channel.kind === "local") {
    const model = models.find((entry) => entry.id === channel.local?.modelId);
    if (model && model.status !== "downloaded") return false;
  }
  if (!isChannelProbeFresh(channel)) return false;
  if (isChannelCooldownActive(channel, nowMs)) return false;
  return true;
}

export function resolveVoicePrioritySummary(
  channels: readonly VoiceChannelConfig[],
  models: readonly VoiceLocalModelEntry[] = [],
  nowMs = Date.now(),
): VoicePrioritySummary {
  const configuredChannels = [...channels];
  const ready = configuredChannels.filter((channel) =>
    isChannelReadyForDictation(channel, models, nowMs),
  );
  // 禁止作为备用的渠道只允许出现在首位（首选）；非首位时跳过。
  const effectiveCandidates = ready.filter((channel, index) =>
    index === 0 ? true : channel.allowAsFallback,
  );
  return {
    configuredChannels,
    effectivePrimary: effectiveCandidates[0] ?? null,
    effectiveCandidates,
  };
}

/**
 * 判定编辑字段是否影响识别参数或授权目标。
 * 仅改名或排序不递增 configRevision，检测结果继续保留；地址、协议、模型、供应商或密钥版本变动则必须重测。
 */
export function doesChannelEditInvalidateProbe(
  existing: VoiceChannelConfig,
  next: VoiceChannelDraft,
): boolean {
  if (existing.kind !== next.kind) return true;
  if (existing.kind === "funasr") {
    const prev = existing.funasr;
    const fields = next.funasr;
    return (
      !sameFunAsrEndpoint(prev?.url, fields?.url) ||
      Boolean(next.pendingApiKey?.trim()) ||
      (fields?.credentialConfigured !== undefined &&
        fields.credentialConfigured !== Boolean(prev?.credentialConfigured)) ||
      (fields?.credentialVersion !== undefined &&
        fields.credentialVersion !== (prev?.credentialVersion ?? 0))
    );
  }
  if (existing.kind === "local") {
    return (
      (existing.local?.modelId ?? "") !== (next.local?.modelId ?? "") ||
      (existing.local?.revision ?? "") !== (next.local?.revision ?? "")
    );
  }
  const prevAi = existing.aiProvider;
  const nextAi = next.aiProvider;
  if (next.pendingApiKey?.trim()) return true;
  return (
    (prevAi?.mode ?? "existing") !== (nextAi?.mode ?? "existing") ||
    (prevAi?.providerId ?? "") !== (nextAi?.providerId ?? "") ||
    (prevAi?.credentialId ?? "") !== (nextAi?.credentialId ?? "") ||
    (prevAi?.apiBaseUrl?.trim() ?? "") !== (nextAi?.apiBaseUrl?.trim() ?? "") ||
    (prevAi?.modelId.trim() ?? "") !== (nextAi?.modelId.trim() ?? "") ||
    (prevAi?.credentialVersion ?? 0) !== (nextAi?.credentialVersion ?? 0)
  );
}

export function getChannelRecipientLabel(
  channel: Pick<VoiceChannelConfig, "kind" | "funasr" | "local" | "aiProvider" | "name">,
): string {
  if (channel.kind === "funasr") {
    const url = channel.funasr?.url.trim() ?? "";
    return validateFunAsrUrl(url) ? channel.name : url;
  }
  if (channel.kind === "aiProvider") {
    if (channel.aiProvider?.mode === "standalone") {
      return channel.aiProvider.apiBaseUrl?.trim() || channel.name;
    }
    return channel.aiProvider?.providerId || channel.name;
  }
  return channel.local?.modelId || channel.name;
}

export function formatVoiceElapsed(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function formatVoiceProbeTime(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const seconds = String(date.getSeconds()).padStart(2, "0");
  return `${hours}:${minutes}:${seconds}`;
}

/** 从存储中剥离任何潜在敏感字段，确保 localStorage 只落盘非敏感配置元数据。 */
export function sanitizePersistedVoiceConfig(raw: unknown): VoicePersistedConfig {
  if (!raw || typeof raw !== "object") {
    return createDefaultVoicePersistedConfig();
  }
  const obj = raw as Partial<VoicePersistedConfig>;
  if (!Array.isArray(obj.channels)) {
    return createDefaultVoicePersistedConfig();
  }
  const channels: VoiceChannelConfig[] = [];
  for (const item of obj.channels) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Partial<VoiceChannelConfig>;
    if (
      typeof candidate.id !== "string" ||
      !candidate.id.trim() ||
      typeof candidate.name !== "string" ||
      (candidate.kind !== "funasr" && candidate.kind !== "local" && candidate.kind !== "aiProvider")
    ) {
      continue;
    }
    // 缓存中若混入带参数地址，整条跳过，避免保留旧的授权和检测结果。
    const url = String(candidate.funasr?.url ?? "").trim();
    if (candidate.kind === "funasr" && validateFunAsrUrl(url)) continue;
    const probe = candidate.probe;
    const sanitizedProbeStatus =
      probe?.status === "passed" ||
      probe?.status === "failed" ||
      probe?.status === "unavailable" ||
      probe?.status === "untested"
        ? probe.status
        : "untested";
    channels.push({
      id: candidate.id,
      name: candidate.name.trim(),
      kind: candidate.kind,
      enabled: Boolean(candidate.enabled),
      allowAsFallback: candidate.allowAsFallback !== false,
      remoteConsentAccepted: Boolean(candidate.remoteConsentAccepted),
      configRevision:
        typeof candidate.configRevision === "number" && Number.isFinite(candidate.configRevision)
          ? Math.max(1, Math.floor(candidate.configRevision))
          : 1,
      ...(candidate.kind === "funasr"
        ? {
            funasr: {
              url,
              credentialConfigured: candidate.funasr?.credentialConfigured === true,
              credentialVersion:
                typeof candidate.funasr?.credentialVersion === "number"
                  ? candidate.funasr.credentialVersion
                  : 0,
            },
          }
        : {}),
      ...(candidate.kind === "local" && candidate.local?.modelId
        ? {
            local: {
              modelId: String(candidate.local.modelId),
              revision: String(candidate.local.revision ?? "480ms-punct-int8"),
            },
          }
        : {}),
      ...(candidate.kind === "aiProvider" && candidate.aiProvider
        ? {
            aiProvider: {
              mode: candidate.aiProvider.mode === "standalone" ? "standalone" : "existing",
              ...(candidate.aiProvider.providerId
                ? { providerId: String(candidate.aiProvider.providerId) }
                : {}),
              ...(candidate.aiProvider.credentialId
                ? { credentialId: String(candidate.aiProvider.credentialId) }
                : {}),
              ...(candidate.aiProvider.apiBaseUrl
                ? { apiBaseUrl: String(candidate.aiProvider.apiBaseUrl).trim() }
                : {}),
              modelId: String(candidate.aiProvider.modelId ?? "").trim(),
              credentialConfigured: Boolean(candidate.aiProvider.credentialConfigured),
              credentialVersion:
                typeof candidate.aiProvider.credentialVersion === "number"
                  ? candidate.aiProvider.credentialVersion
                  : 0,
            },
          }
        : {}),
      probe: {
        status: sanitizedProbeStatus,
        ...(typeof probe?.testedRevision === "number"
          ? { testedRevision: probe.testedRevision }
          : {}),
        ...(typeof probe?.testedAt === "string" ? { testedAt: probe.testedAt } : {}),
        ...(typeof probe?.latencyMs === "number" ? { latencyMs: probe.latencyMs } : {}),
        ...(typeof probe?.reason === "string" ? { reason: probe.reason } : {}),
        ...(typeof probe?.cooldownUntil === "string" ? { cooldownUntil: probe.cooldownUntil } : {}),
      },
    });
  }
  return {
    schemaVersion: 1,
    revision:
      typeof obj.revision === "number" && Number.isFinite(obj.revision)
        ? Math.max(1, Math.floor(obj.revision))
        : 1,
    channels,
  };
}

/** Host 返回稳定故障码，状态行与切换提示都使用当前界面语言。 */
export function voiceFailureLabel(code: string | undefined, text: (id: string) => string) {
  switch (code) {
    case "network_error":
      return text("voiceInput.reason.network");
    case "timeout":
      return text("voiceInput.reason.timeout");
    case "rate_limited":
      return text("voiceInput.reason.rate");
    case "aborted":
      return text("voiceInput.reason.aborted");
    case "backend_unavailable":
      return text("voiceInput.reason.unavailable");
    case "unknown_paid_outcome":
      return text("voiceInput.reason.unknownPaidOutcome");
    default:
      return code;
  }
}
