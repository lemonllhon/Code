export type VoiceChannelKind = "funasr" | "local" | "aiProvider";

export type VoiceProbeStatus = "untested" | "probing" | "passed" | "failed" | "unavailable";

export type VoiceLocalModelStatus =
  | "notDownloaded"
  | "downloading"
  | "downloaded"
  | "corrupted"
  | "deleting";

export type VoiceAiProviderMode = "existing" | "standalone";

export interface VoiceProbeRecord {
  status: VoiceProbeStatus;
  testedRevision?: number;
  testedAt?: string;
  latencyMs?: number;
  reason?: string;
  cooldownUntil?: string;
}

export interface VoiceFunAsrConfig {
  url: string;
}

export interface VoiceLocalModelConfig {
  modelId: string;
  revision: string;
}

export interface VoiceAiProviderConfig {
  mode: VoiceAiProviderMode;
  providerId?: string;
  credentialId?: string;
  apiBaseUrl?: string;
  modelId: string;
  /** 仅记录是否已提交给 Host 加密保存，绝不在配置或 localStorage 中保存明文密钥。 */
  credentialConfigured?: boolean;
  /** 凭据版本号；变更后自动使旧检测失效。 */
  credentialVersion?: number;
}

export interface VoiceChannelConfig {
  id: string;
  name: string;
  kind: VoiceChannelKind;
  enabled: boolean;
  /** 关闭后仅作为首选，禁止在首选失败时作为备用接收整段录音。 */
  allowAsFallback: boolean;
  /** 远程渠道启用前必须显式确认接收方与整段录音重放风险。 */
  remoteConsentAccepted: boolean;
  /** 仅影响需要检测/重新校验的关键参数变化时递增，改名与排序不递增。 */
  configRevision: number;
  funasr?: VoiceFunAsrConfig;
  local?: VoiceLocalModelConfig;
  aiProvider?: VoiceAiProviderConfig;
  probe: VoiceProbeRecord;
}

export interface VoiceLocalModelEntry {
  id: string;
  name: string;
  engine: string;
  languages: string;
  revision: string;
  compressedSizeMb: number;
  estimatedDiskMb: number;
  status: VoiceLocalModelStatus;
  progress: number;
  error?: string;
  noteKey?: string;
}

export interface VoicePersistedConfig {
  schemaVersion: 1;
  revision: number;
  channels: VoiceChannelConfig[];
}

export interface VoiceProbeResult {
  ok: boolean;
  latencyMs?: number;
  reason?: string;
  unavailable?: boolean;
  cooldownUntil?: string;
}

export interface VoiceDownloadProgress {
  progress: number;
  status: VoiceLocalModelStatus;
  error?: string;
}

export type VoiceDictationEvent =
  | {
      type: "ready";
      attemptId: string;
      channelId: string;
      channelName: string;
      generation: number;
      fallbackReason?: string;
      isBatchOnly?: boolean;
    }
  | {
      type: "fallback";
      attemptId: string;
      channelId: string;
      channelName: string;
      generation: number;
      reason: string;
      isBatchOnly?: boolean;
    }
  | {
      type: "interim";
      attemptId: string;
      generation: number;
      seq: number;
      text: string;
    }
  | {
      type: "final";
      attemptId: string;
      generation: number;
      seq: number;
      text: string;
    }
  | {
      type: "error";
      attemptId: string;
      generation: number;
      code:
        | "backend_unavailable"
        | "no_available_channel"
        | "permission_denied"
        | "device_unavailable"
        | "network_error"
        | "timeout"
        | "rate_limited"
        | "unknown_paid_outcome"
        | "aborted";
      message?: string;
    };

export interface VoiceDictationStartRequest {
  attemptId: string;
  targetKey: string;
  channels: readonly VoiceChannelConfig[];
  onEvent: (event: VoiceDictationEvent) => void;
}

/**
 * 语音输入前端适配器契约：与未来 Host 侧 `IVoiceInputService` 对齐。
 * 未接入后端时保持 undefined，UI 会诚实提示“等待基础 Host 语音服务接入”而不伪造成功。
 */
export interface VoiceInputAdapter {
  readonly kind: "host" | "mock";
  /** true 表示处于独立 Web 服务器本地能力模式，需提示音频发往 Web 服务器。 */
  readonly isServerLocal?: boolean;
  probeChannel(channel: VoiceChannelConfig, expectedRevision: number): Promise<VoiceProbeResult>;
  startDictation(request: VoiceDictationStartRequest): Promise<void>;
  pushAudio?(attemptId: string, seq: number, pcmBytes: Uint8Array): Promise<void>;
  finishDictation(attemptId: string): Promise<void>;
  cancelDictation(attemptId: string): Promise<void>;
  downloadLocalModel?(
    modelId: string,
    onProgress: (update: VoiceDownloadProgress) => void,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; error?: string }>;
  cancelLocalModelDownload?(modelId: string): Promise<void>;
  deleteLocalModel?(modelId: string): Promise<{ ok: boolean; error?: string }>;
  saveStandaloneCredential?(
    channelId: string,
    apiKey: string,
  ): Promise<{ ok: boolean; credentialVersion: number }>;
  clearStandaloneCredential?(channelId: string): Promise<void>;
}

export interface VoiceDictationConflict {
  attemptId: string;
  targetKey: string;
  text: string;
}

export type VoiceDictationPhase =
  | "idle"
  | "connecting"
  | "recording"
  | "finalizing"
  | "conflict"
  | "error";

export interface VoiceActiveDictationState {
  attemptId: string | null;
  targetKey: string | null;
  phase: VoiceDictationPhase;
  channelId: string | null;
  channelName: string | null;
  fallbackReason: string | null;
  isBatchOnly: boolean;
  interimText: string;
  finalText: string | null;
  elapsedSeconds: number;
  audioLevel: number;
  errorCode: string | null;
  errorMessage: string | null;
  canAdoptPreview: boolean;
  conflict: VoiceDictationConflict | null;
}

export interface VoicePrioritySummary {
  configuredChannels: VoiceChannelConfig[];
  effectivePrimary: VoiceChannelConfig | null;
  effectiveCandidates: VoiceChannelConfig[];
}

export type VoiceChannelDraft = Omit<VoiceChannelConfig, "id" | "configRevision" | "probe"> & {
  id?: string;
  /** 仅在表单内存态传递，保存后由 store 提交适配器并清空，绝不持久化到 localStorage。 */
  pendingApiKey?: string;
};
