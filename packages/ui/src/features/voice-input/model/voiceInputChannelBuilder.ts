import {
  createVoiceId,
  doesChannelEditInvalidateProbe,
  isRemoteVoiceChannel,
} from "./voiceInputDefaults.js";
import type { VoiceChannelConfig, VoiceChannelDraft } from "./voiceInputTypes.js";

function buildAiProviderPayload(draft: VoiceChannelDraft) {
  if (draft.kind !== "aiProvider") return {};
  return {
    aiProvider: {
      mode:
        draft.aiProvider?.mode === "standalone" ? ("standalone" as const) : ("existing" as const),
      ...(draft.aiProvider?.providerId ? { providerId: draft.aiProvider.providerId } : {}),
      ...(draft.aiProvider?.credentialId ? { credentialId: draft.aiProvider.credentialId } : {}),
      ...(draft.aiProvider?.apiBaseUrl ? { apiBaseUrl: draft.aiProvider.apiBaseUrl.trim() } : {}),
      modelId: draft.aiProvider?.modelId.trim() ?? "",
      credentialConfigured: Boolean(
        draft.pendingApiKey?.trim() || draft.aiProvider?.credentialConfigured,
      ),
      credentialVersion: draft.aiProvider?.credentialVersion ?? 0,
    },
  };
}

/**
 * 统一构造新增/编辑后的渠道配置。
 * 改名不递增 configRevision，保留既有检测结果；关键参数变化则重置检测态。
 */
export function buildVoiceChannelFromDraft(
  draft: VoiceChannelDraft,
  existing?: VoiceChannelConfig,
): VoiceChannelConfig {
  const isRemote = isRemoteVoiceChannel(draft.kind);
  const nextConsent = isRemote ? Boolean(draft.remoteConsentAccepted) : true;
  const invalidatesProbe = existing ? doesChannelEditInvalidateProbe(existing, draft) : true;
  const configRevision = existing
    ? invalidatesProbe
      ? existing.configRevision + 1
      : existing.configRevision
    : 1;

  return {
    id: existing?.id ?? createVoiceId("voice"),
    name: draft.name.trim(),
    kind: draft.kind,
    enabled: isRemote && !nextConsent ? false : Boolean(draft.enabled),
    allowAsFallback: draft.allowAsFallback,
    remoteConsentAccepted: nextConsent,
    configRevision,
    ...(draft.kind === "funasr" ? { funasr: { url: draft.funasr?.url.trim() ?? "" } } : {}),
    ...(draft.kind === "local"
      ? {
          local: {
            modelId: draft.local?.modelId ?? "x-asr-480ms-punct-int8",
            revision: draft.local?.revision ?? "480ms-punct-int8",
          },
        }
      : {}),
    ...buildAiProviderPayload(draft),
    probe: existing && !invalidatesProbe ? existing.probe : { status: "untested" },
  };
}
