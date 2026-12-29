import { useState } from "react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { isPaidVoiceChannel } from "../model/voiceInputDefaults.js";
import { useVoiceInputStore } from "../model/voiceInputStore.js";
import type {
  VoiceChannelConfig,
  VoiceChannelDraft,
  VoiceInputAdapter,
  VoiceLocalModelEntry,
} from "../model/voiceInputTypes.js";

export function useVoiceSettingsActions(adapter: VoiceInputAdapter | null) {
  const { intl } = useLCodeIntl();
  const text = (id: string) => intl.formatMessage({ id });

  const channels = useVoiceInputStore((state) => state.channels);
  const localModels = useVoiceInputStore((state) => state.localModels);
  const upsertChannel = useVoiceInputStore((state) => state.upsertChannel);
  const markChannelProbing = useVoiceInputStore((state) => state.markChannelProbing);
  const markChannelProbeResult = useVoiceInputStore((state) => state.markChannelProbeResult);
  const markAiCredentialVersion = useVoiceInputStore((state) => state.markAiCredentialVersion);
  const updateLocalModel = useVoiceInputStore((state) => state.updateLocalModel);

  const [inlineNotice, setInlineNotice] = useState<string | null>(null);
  const [batchProbing, setBatchProbing] = useState(false);

  const runProbe = async (channel: VoiceChannelConfig) => {
    setInlineNotice(null);
    if (!adapter) {
      // 未接入后端时不伪造检测失败状态，仅提示等待基础 Host 语音服务接入。
      setInlineNotice(text("voiceInput.row.backendMissing"));
      return;
    }
    const expectedRevision = markChannelProbing(channel.id);
    if (expectedRevision === null) return;
    try {
      const result = await adapter.probeChannel(channel, expectedRevision);
      markChannelProbeResult(channel.id, expectedRevision, result);
    } catch (error) {
      markChannelProbeResult(channel.id, expectedRevision, {
        ok: false,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const runBatchProbe = async () => {
    const eligible = channels.filter((channel) => {
      if (isPaidVoiceChannel(channel)) return false;
      // 未下载的本地离线模型无法执行真实检测，批量检测与单行按钮保持一致跳过。
      if (channel.kind === "local") {
        const model = localModels.find((entry) => entry.id === channel.local?.modelId);
        if (model && model.status !== "downloaded") return false;
      }
      return true;
    });
    if (eligible.length === 0) {
      setInlineNotice(text("voiceInput.card.batchNoEligible"));
      return;
    }
    setBatchProbing(true);
    setInlineNotice(null);
    try {
      for (const channel of eligible) {
        await runProbe(channel);
      }
    } finally {
      setBatchProbing(false);
    }
  };

  const saveChannel = (draft: VoiceChannelDraft) => {
    const pendingKey = draft.pendingApiKey?.trim();
    const saved = upsertChannel({ ...draft, pendingApiKey: undefined });
    if (pendingKey && adapter?.saveStandaloneCredential) {
      void adapter
        .saveStandaloneCredential(saved.id, pendingKey)
        .then((res) => {
          if (res.ok) markAiCredentialVersion(saved.id, res.credentialVersion);
        })
        .catch(() => {
          setInlineNotice(text("voiceInput.row.backendMissing"));
        });
    }
  };

  const downloadModel = (model: VoiceLocalModelEntry) => {
    if (!adapter?.downloadLocalModel) return;
    updateLocalModel(model.id, { status: "downloading", progress: 0, error: undefined });
    void adapter
      .downloadLocalModel(model.id, (progress) => updateLocalModel(model.id, progress))
      .then((res) => {
        if (res.ok) {
          updateLocalModel(model.id, { status: "downloaded", progress: 100, error: undefined });
        } else {
          updateLocalModel(model.id, {
            status: "corrupted",
            error: res.error || text("voiceInput.status.failed"),
          });
        }
      })
      .catch((error) => {
        updateLocalModel(model.id, {
          status: "corrupted",
          error: error instanceof Error ? error.message : String(error),
        });
      });
  };

  const cancelModelDownload = (model: VoiceLocalModelEntry) => {
    void adapter?.cancelLocalModelDownload?.(model.id);
    updateLocalModel(model.id, { status: "notDownloaded", progress: 0, error: undefined });
  };

  const deleteModel = (model: VoiceLocalModelEntry) => {
    updateLocalModel(model.id, { status: "deleting" });
    if (!adapter?.deleteLocalModel) {
      updateLocalModel(model.id, { status: "notDownloaded", progress: 0, error: undefined });
      return;
    }
    void adapter
      .deleteLocalModel(model.id)
      .then((res) => {
        if (res.ok) {
          updateLocalModel(model.id, { status: "notDownloaded", progress: 0, error: undefined });
        } else {
          updateLocalModel(model.id, { status: "downloaded", error: res.error });
        }
      })
      .catch((error) => {
        updateLocalModel(model.id, {
          status: "downloaded",
          error: error instanceof Error ? error.message : String(error),
        });
      });
  };

  const addModelAsChannel = (model: VoiceLocalModelEntry) => {
    if (channels.some((item) => item.kind === "local" && item.local?.modelId === model.id)) {
      return;
    }
    upsertChannel({
      name: model.name,
      kind: "local",
      enabled: model.status === "downloaded",
      allowAsFallback: true,
      remoteConsentAccepted: true,
      local: { modelId: model.id, revision: model.revision },
    });
  };

  return {
    inlineNotice,
    batchProbing,
    runProbe,
    runBatchProbe,
    saveChannel,
    downloadModel,
    cancelModelDownload,
    deleteModel,
    addModelAsChannel,
  };
}
