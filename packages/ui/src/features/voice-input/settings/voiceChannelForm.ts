import {
  createDefaultLocalModels,
  sameFunAsrEndpoint,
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

export interface FunAsrFields {
  url: string;
  token: string;
  clear?: boolean;
  rejected?: "voiceInput.dialog.urlErrorCredentials" | "voiceInput.dialog.funasrLinkInvalid";
}

function validToken(token: string) {
  return token.trim().length > 0 && token.length <= 8192 && !/[\r\n]/.test(token);
}

// 带令牌的原始链接不能进入地址框、授权文案或配置。错误链接整体拒绝，防止误存无鉴权地址。
export function editFunAsrUrl(raw: string, current: FunAsrFields): FunAsrFields {
  const value = raw.trim().replace(/^wss\\:\/\//i, "wss://");
  const rejected: FunAsrFields = {
    url: "",
    token: "",
    rejected: "voiceInput.dialog.funasrLinkInvalid",
  };
  if (value.includes("#")) return rejected;
  const query = value.indexOf("?");
  const url = query < 0 ? value : value.slice(0, query);
  if (url.includes("@") && validateFunAsrUrl(url)) {
    return { ...rejected, rejected: "voiceInput.dialog.urlErrorCredentials" };
  }
  if (query < 0) {
    return sameFunAsrEndpoint(url, current.url) ? { ...current, url } : { url, token: "" };
  }
  const encoded = /^token=([^&]+)$/.exec(value.slice(query + 1))?.[1];
  if (!encoded || !/^wss:\/\//i.test(url) || validateFunAsrUrl(url)) return rejected;
  try {
    // 令牌可能采用 Base64，不能按表单编码把原始加号转为空格。
    const token = decodeURIComponent(encoded);
    return validToken(token) ? { url, token } : rejected;
  } catch {
    return rejected;
  }
}

export interface VoiceChannelFormValues {
  kind: VoiceChannelKind;
  name: string;
  funasr: FunAsrFields;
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
  const { url, token, clear, rejected } = values.funasr;
  const sameFunAsr = sameFunAsrEndpoint(url, editing?.funasr?.url);
  const sameCredential =
    editing?.aiProvider?.mode === "standalone" &&
    values.aiMode === "standalone" &&
    editing.aiProvider.apiBaseUrl === values.apiBaseUrl.trim() &&
    editing.aiProvider.credentialConfigured;
  if (!values.name.trim()) errors.name = text("voiceInput.dialog.nameErrorRequired");

  if (values.kind === "funasr") {
    const urlError = validateFunAsrUrl(url);
    if (urlError === "required") errors.url = text("voiceInput.dialog.urlErrorRequired");
    if (urlError === "invalidUrl") errors.url = text("voiceInput.dialog.urlErrorInvalid");
    if (urlError === "invalidProtocol") errors.url = text("voiceInput.dialog.urlErrorProtocol");
    if (urlError === "credentials") errors.url = text("voiceInput.dialog.urlErrorCredentials");
    if (urlError === "restricted") errors.url = text("voiceInput.dialog.serviceUrlRestricted");
    if (rejected) errors.url = text(rejected);
    else if (!urlError && token && (!/^wss:\/\//i.test(url) || !validToken(token))) {
      errors.url = text("voiceInput.dialog.funasrTokenInvalid");
    }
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
      ...(values.kind === "funasr"
        ? {
            funasr: {
              url: url.trim(),
              credentialConfigured: Boolean(
                sameFunAsr && !clear && editing?.funasr?.credentialConfigured,
              ),
              credentialVersion: sameFunAsr ? (editing?.funasr?.credentialVersion ?? 0) : 0,
            },
            ...(token ? { pendingApiKey: token.trim() } : {}),
          }
        : {}),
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
