import {
  createDefaultLocalModels,
  validateFunAsrUrl,
  validateHttpBaseUrl,
} from "../model/voiceInputDefaults.js";
import type {
  VoiceAiProviderMode,
  VoiceChannelConfig,
  VoiceChannelDraft,
  VoiceChannelKind,
} from "../model/voiceInputTypes.js";

const DEFAULT_LOCAL_MODEL = createDefaultLocalModels()[0];
export const DEFAULT_LOCAL_MODEL_ID = DEFAULT_LOCAL_MODEL?.id ?? "x-asr-480ms-punct-int8";

export interface VoiceChannelFormValues {
  kind: VoiceChannelKind;
  name: string;
  funasrUrl: string;
  localModelId: string;
  aiMode: VoiceAiProviderMode;
  providerId: string;
  apiBaseUrl: string;
  apiKey: string;
  transcriptionModel: string;
  allowAsFallback: boolean;
  enabled: boolean;
  remoteConsentAccepted: boolean;
}

export interface VoiceChannelFormErrors {
  name?: string;
  url?: string;
  provider?: string;
  apiKey?: string;
  model?: string;
}

export function validateAndBuildVoiceChannelDraft(
  values: VoiceChannelFormValues,
  editing: VoiceChannelConfig | null,
  text: (id: string) => string,
): { draft?: VoiceChannelDraft; errors?: VoiceChannelFormErrors } {
  const errors: VoiceChannelFormErrors = {};
  const sameCredential =
    editing?.aiProvider?.mode === "standalone" &&
    values.aiMode === "standalone" &&
    editing.aiProvider.apiBaseUrl === values.apiBaseUrl.trim() &&
    editing.aiProvider.credentialConfigured;
  if (!values.name.trim()) errors.name = text("voiceInput.dialog.nameErrorRequired");

  if (values.kind === "funasr") {
    const urlError = validateFunAsrUrl(values.funasrUrl);
    if (urlError === "required") errors.url = text("voiceInput.dialog.urlErrorRequired");
    if (urlError === "invalidUrl") errors.url = text("voiceInput.dialog.urlErrorInvalid");
    if (urlError === "invalidProtocol") errors.url = text("voiceInput.dialog.urlErrorProtocol");
    if (urlError === "credentials") errors.url = text("voiceInput.dialog.urlErrorCredentials");
    if (urlError === "restricted") errors.url = text("voiceInput.dialog.serviceUrlRestricted");
  }

  if (values.kind === "aiProvider") {
    if (values.aiMode === "existing" && !values.providerId.trim()) {
      errors.provider = text("voiceInput.dialog.aiProviderRequired");
    }
    if (values.aiMode === "standalone") {
      const urlError = validateHttpBaseUrl(values.apiBaseUrl);
      if (!sameCredential && !values.apiKey.trim())
        errors.apiKey = text("voiceInput.dialog.apiKeyRequired");
      if (urlError === "required") errors.url = text("voiceInput.dialog.urlErrorRequired");
      if (urlError === "invalidUrl") errors.url = text("voiceInput.dialog.urlErrorInvalid");
      if (urlError === "credentials") errors.url = text("voiceInput.dialog.urlErrorCredentials");
      if (urlError === "restricted") errors.url = text("voiceInput.dialog.serviceUrlRestricted");
    }
    if (!values.transcriptionModel.trim()) {
      errors.model = text("voiceInput.dialog.transcriptionModelRequired");
    }
  }

  if (Object.keys(errors).length > 0) {
    return { errors };
  }

  const isRemote = values.kind === "funasr" || values.kind === "aiProvider";
  const effectiveConsent = isRemote ? values.remoteConsentAccepted : true;
  return {
    draft: {
      ...(editing ? { id: editing.id } : {}),
      name: values.name.trim(),
      kind: values.kind,
      enabled: isRemote && !effectiveConsent ? false : values.enabled,
      allowAsFallback: values.allowAsFallback,
      remoteConsentAccepted: effectiveConsent,
      ...(values.kind === "funasr" ? { funasr: { url: values.funasrUrl.trim() } } : {}),
      ...(values.kind === "local"
        ? {
            local: {
              modelId: values.localModelId,
              revision: DEFAULT_LOCAL_MODEL?.revision ?? "480ms-punct-int8",
            },
          }
        : {}),
      ...(values.kind === "aiProvider"
        ? {
            aiProvider: {
              mode: values.aiMode,
              ...(values.aiMode === "existing" ? { providerId: values.providerId } : {}),
              ...(values.aiMode === "standalone" ? { apiBaseUrl: values.apiBaseUrl.trim() } : {}),
              modelId: values.transcriptionModel.trim(),
              credentialConfigured: Boolean(sameCredential),
              credentialVersion: sameCredential ? (editing?.aiProvider?.credentialVersion ?? 0) : 0,
            },
            ...(values.aiMode === "standalone" && values.apiKey.trim()
              ? { pendingApiKey: values.apiKey.trim() }
              : {}),
          }
        : {}),
    },
  };
}
