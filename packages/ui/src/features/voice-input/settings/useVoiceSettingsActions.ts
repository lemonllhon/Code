import { useState } from "react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { buildVoiceChannelFromDraft } from "../model/voiceInputChannelBuilder.js";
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
  const updateLocalModel = useVoiceInputStore((state) => state.updateLocalModel);

  const [inlineNotice, setInlineNotice] = useState<string | null>(null);
  const [batchProbing, setBatchProbing] = useState(false);

  const runProbe = async (channel: VoiceChannelConfig, paidConfirmed = false) => {
    setInlineNotice(null);
    if (!adapter) {
      // 未接入后端时不伪造检测失败状态，仅提示等待基础 Host 语音服务接入。
      setInlineNotice(text("voiceInput.row.backendMissing"));
      return;
    }
    // 排队时确认的是旧类型和旧接收方，不能用后来改过的行替换检测目标。
    const current = useVoiceInputStore.getState().channels.find((item) => item.id === channel.id);
    if (
      !current ||
      current.kind !== channel.kind ||
      current.configRevision !== channel.configRevision ||
      (isPaidVoiceChannel(current) && !paidConfirmed)
    )
      return;
    const expectedRevision = markChannelProbing(channel.id);
    if (expectedRevision === null) return;
    try {
      const result = await adapter.probeChannel(channel, expectedRevision, paidConfirmed);
      if (adapter.kind !== "host") markChannelProbeResult(channel.id, expectedRevision, result);
    } catch {
      if (adapter.kind === "host") setInlineNotice(text("voiceInput.card.requestFailed"));
      else markChannelProbeResult(channel.id, expectedRevision, { ok: false });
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

  const saveChannel = async (
    draft: VoiceChannelDraft,
    editing: VoiceChannelConfig | null = null,
  ) => {
    if (!adapter?.changeConfig) {
      if (adapter?.kind === "host") return false;
      // 临时适配器只能保存公开配置，不能丢掉令牌后假报保存成功。
      if (draft.kind === "funasr" && draft.pendingApiKey) return false;
      upsertChannel({ ...draft, pendingApiKey: undefined });
      return true;
    }
    const saved = buildVoiceChannelFromDraft(draft, editing ?? undefined);
    const key = draft.pendingApiKey?.trim();
    try {
      await adapter.changeConfig(
        (current) => {
          if (!editing) return [...current, saved];
          const previous = current.find((c) => c.id === editing.id);
          if (
            !previous ||
            previous.configRevision !== editing.configRevision ||
            previous.enabled !== editing.enabled ||
            previous.name !== editing.name ||
            previous.allowAsFallback !== editing.allowAsFallback ||
            previous.remoteConsentAccepted !== editing.remoteConsentAccepted
          ) {
            throw Error("Voice channel changed");
          }
          return current.map((channel) => (channel.id === saved.id ? saved : channel));
        },
        key ? { channelId: saved.id, apiKey: key } : undefined,
      );
      setInlineNotice(null);
      return true;
    } catch {
      return false;
    }
  };

  const notifyFailure = () => setInlineNotice(text("voiceInput.card.requestFailed"));
  const change = (edit: (current: VoiceChannelConfig[]) => VoiceChannelConfig[]) => {
    setInlineNotice(null);
    void adapter?.changeConfig?.(edit).catch(notifyFailure);
  };
  const removeChannel = (id: string) => {
    if (!adapter?.changeConfig) return useVoiceInputStore.getState().removeChannel(id);
    change((current) => current.filter((c) => c.id !== id));
  };
  const setChannelEnabled = (id: string, enabled: boolean) => {
    if (!adapter?.changeConfig) return useVoiceInputStore.getState().setChannelEnabled(id, enabled);
    change((current) => current.map((c) => (c.id === id ? { ...c, enabled } : c)));
  };
  const moveChannel = (from: number, to: number) => {
    if (!adapter?.changeConfig) return useVoiceInputStore.getState().moveChannel(from, to);
    const source = channels[from]?.id,
      target = channels[to]?.id;
    change((current) => {
      const fromIndex = current.findIndex((c) => c.id === source);
      const toIndex = current.findIndex((c) => c.id === target);
      if (fromIndex < 0 || toIndex < 0) throw Error("Voice channel changed");
      const sorted = current.slice();
      sorted.splice(toIndex, 0, ...sorted.splice(fromIndex, 1));
      return sorted;
    });
  };

  const downloadModel = (model: VoiceLocalModelEntry) => {
    if (!adapter?.downloadLocalModel) return;
    if (adapter.kind === "host") {
      void adapter
        .downloadLocalModel(model.id, () => undefined)
        .then((result) => {
          if (!result.ok && result.error) setInlineNotice(result.error);
        })
        .catch(notifyFailure);
      return;
    }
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
    void adapter?.cancelLocalModelDownload?.(model.id).catch(notifyFailure);
    if (adapter?.kind === "host") return;
    updateLocalModel(model.id, { status: "notDownloaded", progress: 0, error: undefined });
  };

  const deleteModel = (model: VoiceLocalModelEntry) => {
    if (adapter?.kind === "host") {
      void adapter
        .deleteLocalModel?.(model.id)
        .then((result) => {
          if (!result.ok) notifyFailure();
        })
        .catch(notifyFailure);
      return;
    }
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
    void saveChannel({
      name: model.name,
      kind: "local",
      enabled: false,
      allowAsFallback: true,
      remoteConsentAccepted: true,
      local: { modelId: model.id, revision: model.revision },
    }).then((ok) => {
      if (!ok) notifyFailure();
    });
  };

  return {
    removeChannel,
    setChannelEnabled,
    moveChannel,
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
