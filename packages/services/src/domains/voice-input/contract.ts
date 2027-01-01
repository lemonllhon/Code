import type { Event } from "@lcode/rpc";
import { ServiceChannels } from "@lcode/shared";
import { createServiceDescriptor } from "#src/di/descriptors.js";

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
  /** 仅含接收地址。WSS 的 token 通过 saveConfig 的独立凭据参数提交。 */
  url: string;
  /** 同址编辑时省略则保留，显式 false 且无新凭据时清除。 */
  credentialConfigured?: boolean;
  /** 由 Host 维护。替换或清除令牌会使旧检测失效。 */
  credentialVersion?: number;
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
      /** 仅限正常结束后无有效人声或无识别结果，撤权与取消绝不设置。 */
      noSpeech?: true;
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

export interface VoiceSnapshot extends VoicePersistedConfig {
  localModels: VoiceLocalModelEntry[];
  isServerLocal: boolean;
}

/** 仅向发起听写的连接发送临时文本。配置变更只发失效通知，由调用方重读。 */
export interface IVoiceInputService {
  readonly onDidChangeVoice: Event<void>;
  readonly onDidDictation: Event<VoiceDictationEvent>;
  getSnapshot(): Promise<VoiceSnapshot>;
  /** credential 仅用于独立供应商密钥或自建 WSS 令牌，不随快照返回。 */
  saveConfig(
    expectedRevision: number,
    channels: VoiceChannelConfig[],
    credential?: { channelId: string; apiKey: string },
  ): Promise<VoiceSnapshot>;
  probeChannel(
    id: string,
    configRevision: number,
    paidConfirmed?: boolean,
  ): Promise<VoiceProbeResult>;
  startDictation(attemptId: string, targetKey: string): Promise<void>;
  pushAudio(attemptId: string, seq: number, pcmBytes: Uint8Array): Promise<void>;
  finishDictation(attemptId: string): Promise<void>;
  cancelDictation(attemptId: string): Promise<void>;
  downloadLocalModel(id: string): Promise<{ ok: boolean; error?: string }>;
  cancelLocalModelDownload(id: string): Promise<void>;
  deleteLocalModel(id: string): Promise<{ ok: boolean; error?: string }>;
}
export const IVoiceInputService = createServiceDescriptor<IVoiceInputService>(
  ServiceChannels.VoiceInput,
);
