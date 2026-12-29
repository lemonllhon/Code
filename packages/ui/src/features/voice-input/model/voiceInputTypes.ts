import type {
  VoiceChannelConfig,
  VoiceDictationEvent,
  VoiceProbeResult,
  VoiceDownloadProgress,
} from "@lcode/services";
export type {
  VoiceChannelKind,
  VoiceProbeStatus,
  VoiceLocalModelStatus,
  VoiceAiProviderMode,
  VoiceProbeRecord,
  VoiceFunAsrConfig,
  VoiceLocalModelConfig,
  VoiceAiProviderConfig,
  VoiceChannelConfig,
  VoiceLocalModelEntry,
  VoicePersistedConfig,
  VoiceProbeResult,
  VoiceDownloadProgress,
  VoiceDictationEvent,
} from "@lcode/services";
export interface VoiceDictationStartRequest {
  attemptId: string;
  targetKey: string;
  channels: readonly VoiceChannelConfig[];
  onEvent: (event: VoiceDictationEvent) => void;
}

/** 生产环境由基础 Host 负责持久化，测试 fixture 可以注入纯内存适配器。 */
export interface VoiceInputAdapter {
  readonly kind: "host" | "mock";
  /** true 表示处于独立 Web 服务器本地能力模式，需提示音频发往 Web 服务器。 */
  readonly isServerLocal?: boolean;
  refresh?(): Promise<void>;
  changeConfig?(
    edit: (channels: VoiceChannelConfig[]) => VoiceChannelConfig[],
    credential?: { channelId: string; apiKey: string },
  ): Promise<void>;
  probeChannel(
    channel: VoiceChannelConfig,
    expectedRevision: number,
    paidConfirmed?: boolean,
  ): Promise<VoiceProbeResult>;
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
