import { create } from "zustand";
import { logger } from "@/shared/lib/logger.js";
import {
  VOICE_INPUT_STORAGE_KEY,
  createDefaultLocalModels,
  createDefaultVoicePersistedConfig,
  isRemoteVoiceChannel,
  sanitizePersistedVoiceConfig,
} from "./voiceInputDefaults.js";
import { buildVoiceChannelFromDraft } from "./voiceInputChannelBuilder.js";
import type {
  VoiceActiveDictationState,
  VoiceChannelConfig,
  VoiceChannelDraft,
  VoiceDownloadProgress,
  VoiceLocalModelEntry,
  VoicePersistedConfig,
  VoiceProbeResult,
} from "./voiceInputTypes.js";

function readStorage(): VoicePersistedConfig {
  if (typeof window === "undefined") return createDefaultVoicePersistedConfig();
  try {
    const raw = window.localStorage.getItem(VOICE_INPUT_STORAGE_KEY);
    if (!raw) return createDefaultVoicePersistedConfig();
    return sanitizePersistedVoiceConfig(JSON.parse(raw));
  } catch (error) {
    logger.warn("[voice-input] 读取本地语音配置失败，已回退默认空配置", {
      error: error instanceof Error ? error.message : String(error),
    });
    return createDefaultVoicePersistedConfig();
  }
}

function writeStorage(config: VoicePersistedConfig): void {
  if (typeof window === "undefined") return;
  try {
    const sanitized = sanitizePersistedVoiceConfig(config);
    window.localStorage.setItem(VOICE_INPUT_STORAGE_KEY, JSON.stringify(sanitized));
  } catch (error) {
    logger.warn("[voice-input] 写入本地语音配置失败", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

const IDLE_DICTATION: VoiceActiveDictationState = {
  attemptId: null,
  targetKey: null,
  phase: "idle",
  channelId: null,
  channelName: null,
  fallbackReason: null,
  isBatchOnly: false,
  interimText: "",
  finalText: null,
  elapsedSeconds: 0,
  audioLevel: 0,
  errorCode: null,
  errorMessage: null,
  canAdoptPreview: false,
  conflict: null,
};

export interface VoiceInputStoreState {
  revision: number;
  channels: VoiceChannelConfig[];
  localModels: VoiceLocalModelEntry[];
  /** 最近一次检测通过后，展示「返回输入框」按钮的引导标志。 */
  hasRecentPassedProbe: boolean;
  /** 全局同一时间最多进行一场听写；不同输入框通过 targetKey 隔离显示。 */
  dictation: VoiceActiveDictationState;

  upsertChannel: (draft: VoiceChannelDraft) => VoiceChannelConfig;
  removeChannel: (channelId: string) => void;
  moveChannel: (fromIndex: number, toIndex: number) => void;
  setChannelEnabled: (channelId: string, enabled: boolean) => void;
  setChannelAllowAsFallback: (channelId: string, allowAsFallback: boolean) => void;
  setChannelRemoteConsent: (channelId: string, accepted: boolean) => void;
  markChannelProbing: (channelId: string) => number | null;
  markChannelProbeResult: (
    channelId: string,
    expectedRevision: number,
    result: VoiceProbeResult,
  ) => boolean;
  markAiCredentialVersion: (channelId: string, credentialVersion: number) => void;

  updateLocalModel: (modelId: string, patch: Partial<VoiceDownloadProgress>) => void;
  resetLocalModels: () => void;

  patchDictation: (patch: Partial<VoiceActiveDictationState>) => void;
  resetDictation: () => void;
  resetStoreForTests: () => void;
}

const initialConfig = readStorage();

export const useVoiceInputStore = create<VoiceInputStoreState>((set, get) => ({
  revision: initialConfig.revision,
  channels: initialConfig.channels,
  localModels: createDefaultLocalModels(),
  hasRecentPassedProbe: false,
  dictation: IDLE_DICTATION,

  upsertChannel: (draft) => {
    const state = get();
    const existing = draft.id ? state.channels.find((item) => item.id === draft.id) : undefined;
    const saved = buildVoiceChannelFromDraft(draft, existing);
    const nextChannels = existing
      ? state.channels.map((item) => (item.id === existing.id ? saved : item))
      : [...state.channels, saved];

    const nextConfig: VoicePersistedConfig = {
      schemaVersion: 1,
      revision: state.revision + 1,
      channels: nextChannels,
    };
    writeStorage(nextConfig);
    set({ revision: nextConfig.revision, channels: nextChannels });
    return saved;
  },

  removeChannel: (channelId) => {
    const state = get();
    const nextChannels = state.channels.filter((item) => item.id !== channelId);
    if (nextChannels.length === state.channels.length) return;
    const nextConfig: VoicePersistedConfig = {
      schemaVersion: 1,
      revision: state.revision + 1,
      channels: nextChannels,
    };
    writeStorage(nextConfig);
    set({ revision: nextConfig.revision, channels: nextChannels });
  },

  moveChannel: (fromIndex, toIndex) => {
    const state = get();
    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex === toIndex ||
      fromIndex >= state.channels.length ||
      toIndex >= state.channels.length
    ) {
      return;
    }
    const nextChannels = [...state.channels];
    const [moved] = nextChannels.splice(fromIndex, 1);
    if (!moved) return;
    nextChannels.splice(toIndex, 0, moved);
    const nextConfig: VoicePersistedConfig = {
      schemaVersion: 1,
      revision: state.revision + 1,
      channels: nextChannels,
    };
    // 排序不递增 configRevision，也不要求重新检测。
    writeStorage(nextConfig);
    set({ revision: nextConfig.revision, channels: nextChannels });
  },

  setChannelEnabled: (channelId, enabled) => {
    const state = get();
    const nextChannels = state.channels.map((item) => {
      if (item.id !== channelId) return item;
      if (enabled && isRemoteVoiceChannel(item.kind) && !item.remoteConsentAccepted) {
        return item;
      }
      return { ...item, enabled };
    });
    const nextConfig: VoicePersistedConfig = {
      schemaVersion: 1,
      revision: state.revision + 1,
      channels: nextChannels,
    };
    writeStorage(nextConfig);
    set({ revision: nextConfig.revision, channels: nextChannels });
  },

  setChannelAllowAsFallback: (channelId, allowAsFallback) => {
    const state = get();
    const nextChannels = state.channels.map((item) =>
      item.id === channelId ? { ...item, allowAsFallback } : item,
    );
    const nextConfig: VoicePersistedConfig = {
      schemaVersion: 1,
      revision: state.revision + 1,
      channels: nextChannels,
    };
    writeStorage(nextConfig);
    set({ revision: nextConfig.revision, channels: nextChannels });
  },

  setChannelRemoteConsent: (channelId, accepted) => {
    const state = get();
    const nextChannels = state.channels.map((item) => {
      if (item.id !== channelId) return item;
      return {
        ...item,
        remoteConsentAccepted: accepted,
        // 撤销授权立即停用远程渠道，防止下次录音或重试继续外发。
        enabled: accepted ? item.enabled : false,
      };
    });
    const nextConfig: VoicePersistedConfig = {
      schemaVersion: 1,
      revision: state.revision + 1,
      channels: nextChannels,
    };
    writeStorage(nextConfig);
    set({ revision: nextConfig.revision, channels: nextChannels });
  },

  markChannelProbing: (channelId) => {
    const state = get();
    const target = state.channels.find((item) => item.id === channelId);
    if (!target) return null;
    const expectedRevision = target.configRevision;
    const nextChannels = state.channels.map((item) =>
      item.id === channelId
        ? {
            ...item,
            probe: {
              ...item.probe,
              status: "probing" as const,
              reason: undefined,
            },
          }
        : item,
    );
    set({ channels: nextChannels });
    return expectedRevision;
  },

  markChannelProbeResult: (channelId, expectedRevision, result) => {
    const state = get();
    const target = state.channels.find((item) => item.id === channelId);
    // 检测返回期间配置版本已变时，丢弃陈旧检测结果，防止旧地址通过状态污染新地址。
    if (!target || target.configRevision !== expectedRevision) {
      return false;
    }
    const testedAt = new Date().toISOString();
    const nextChannels = state.channels.map((item) =>
      item.id === channelId
        ? {
            ...item,
            probe: {
              status: result.ok
                ? ("passed" as const)
                : result.unavailable
                  ? ("unavailable" as const)
                  : ("failed" as const),
              testedRevision: expectedRevision,
              testedAt,
              ...(typeof result.latencyMs === "number" ? { latencyMs: result.latencyMs } : {}),
              ...(result.reason ? { reason: result.reason } : {}),
              ...(result.cooldownUntil ? { cooldownUntil: result.cooldownUntil } : {}),
            },
          }
        : item,
    );
    const nextConfig: VoicePersistedConfig = {
      schemaVersion: 1,
      revision: state.revision + 1,
      channels: nextChannels,
    };
    writeStorage(nextConfig);
    set({
      revision: nextConfig.revision,
      channels: nextChannels,
      hasRecentPassedProbe: result.ok ? true : state.hasRecentPassedProbe,
    });
    return true;
  },

  markAiCredentialVersion: (channelId, credentialVersion) => {
    const state = get();
    const nextChannels = state.channels.map((item) => {
      if (item.id !== channelId || item.kind !== "aiProvider" || !item.aiProvider) return item;
      return {
        ...item,
        configRevision: item.configRevision + 1,
        aiProvider: {
          ...item.aiProvider,
          credentialConfigured: true,
          credentialVersion,
        },
        probe: { status: "untested" as const },
      };
    });
    const nextConfig: VoicePersistedConfig = {
      schemaVersion: 1,
      revision: state.revision + 1,
      channels: nextChannels,
    };
    writeStorage(nextConfig);
    set({ revision: nextConfig.revision, channels: nextChannels });
  },

  updateLocalModel: (modelId, patch) => {
    set((state) => ({
      localModels: state.localModels.map((model) =>
        model.id === modelId ? { ...model, ...patch } : model,
      ),
    }));
  },

  resetLocalModels: () => {
    set({ localModels: createDefaultLocalModels() });
  },

  patchDictation: (patch) => {
    set((state) => ({
      dictation: { ...state.dictation, ...patch },
    }));
  },

  resetDictation: () => {
    set({ dictation: IDLE_DICTATION });
  },

  resetStoreForTests: () => {
    const defaults = createDefaultVoicePersistedConfig();
    writeStorage(defaults);
    set({
      revision: defaults.revision,
      channels: defaults.channels,
      localModels: createDefaultLocalModels(),
      hasRecentPassedProbe: false,
      dictation: IDLE_DICTATION,
    });
  },
}));
