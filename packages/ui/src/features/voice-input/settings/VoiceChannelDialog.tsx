import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { Label } from "@/components/ui/label.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Switch } from "@/components/ui/switch.js";
import { useModelSelectionServiceView } from "@/features/settings/providers/hooks/useModelSelectionView.js";
import { useOptionalServices } from "@/shared/hooks/useServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { VOICE_FUNASR_DEFAULT_ENDPOINT } from "../model/voiceInputDockerCompose.js";
import { createDefaultLocalModels, isRemoteVoiceChannel } from "../model/voiceInputDefaults.js";
import type {
  VoiceAiProviderMode,
  VoiceChannelConfig,
  VoiceChannelDraft,
  VoiceChannelKind,
} from "../model/voiceInputTypes.js";
import { VoiceAiProviderFields } from "./VoiceAiProviderFields.js";
import { VoiceRemoteConsentBox } from "./VoiceRemoteConsentBox.js";
import {
  DEFAULT_LOCAL_MODEL_ID,
  validateAndBuildVoiceChannelDraft,
  type VoiceChannelFormErrors,
} from "./voiceChannelForm.js";

export function VoiceChannelDialog({
  open,
  editing,
  initialKind = "funasr",
  onOpenChange,
  onSave,
}: {
  open: boolean;
  editing: VoiceChannelConfig | null;
  initialKind?: VoiceChannelKind;
  onOpenChange: (open: boolean) => void;
  onSave: (draft: VoiceChannelDraft) => void;
}) {
  const { intl } = useLCodeIntl();
  const text = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);
  const optionalServices = useOptionalServices();
  const catalog = useModelSelectionServiceView(optionalServices?.modelSelectionService, open);
  const existingProviders = catalog.state.status === "ready" ? catalog.state.view.providers : [];

  const [kind, setKind] = useState<VoiceChannelKind>(initialKind);
  const [name, setName] = useState("");
  const [funasrUrl, setFunasrUrl] = useState(VOICE_FUNASR_DEFAULT_ENDPOINT);
  const [localModelId, setLocalModelId] = useState(DEFAULT_LOCAL_MODEL_ID);
  const [aiMode, setAiMode] = useState<VoiceAiProviderMode>("existing");
  const [providerId, setProviderId] = useState("");
  const [apiBaseUrl, setApiBaseUrl] = useState("https://api.openai.com/v1");
  const [apiKey, setApiKey] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);
  const [transcriptionModel, setTranscriptionModel] = useState("whisper-1");
  const [allowAsFallback, setAllowAsFallback] = useState(true);
  const [enabled, setEnabled] = useState(false);
  const [remoteConsentAccepted, setRemoteConsentAccepted] = useState(false);
  const [errors, setErrors] = useState<VoiceChannelFormErrors>({});

  const nameId = useId();
  const urlId = useId();

  useEffect(() => {
    if (!open) {
      setApiKey("");
      setShowApiKey(false);
      return;
    }
    setErrors({});
    setApiKey("");
    setShowApiKey(false);
    setKind(editing?.kind ?? initialKind);
    setName(editing?.name ?? "");
    setFunasrUrl(editing?.funasr?.url ?? VOICE_FUNASR_DEFAULT_ENDPOINT);
    setLocalModelId(editing?.local?.modelId ?? DEFAULT_LOCAL_MODEL_ID);
    setAiMode(
      editing?.aiProvider?.mode ?? (existingProviders.length > 0 ? "existing" : "standalone"),
    );
    setProviderId(editing?.aiProvider?.providerId ?? existingProviders[0]?.providerId ?? "");
    setApiBaseUrl(editing?.aiProvider?.apiBaseUrl ?? "https://api.openai.com/v1");
    setTranscriptionModel(editing?.aiProvider?.modelId ?? "whisper-1");
    setAllowAsFallback(editing?.allowAsFallback ?? true);
    setEnabled(editing?.enabled ?? false);
    setRemoteConsentAccepted(editing?.remoteConsentAccepted ?? false);
  }, [open, editing, initialKind]);

  const isRemote = isRemoteVoiceChannel(kind);
  const recipientPreview =
    kind === "funasr"
      ? funasrUrl.trim() || VOICE_FUNASR_DEFAULT_ENDPOINT
      : kind === "aiProvider"
        ? aiMode === "standalone"
          ? apiBaseUrl.trim() || "https://api.openai.com/v1"
          : existingProviders.find((item) => item.providerId === providerId)?.providerName ||
            providerId ||
            "AI provider"
        : localModelId;

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const result = validateAndBuildVoiceChannelDraft(
      {
        kind,
        name,
        funasrUrl,
        localModelId,
        aiMode,
        providerId,
        apiBaseUrl,
        apiKey,
        transcriptionModel,
        allowAsFallback,
        enabled,
        remoteConsentAccepted,
      },
      editing,
      text,
    );
    if (result.errors || !result.draft) {
      setErrors(result.errors ?? {});
      return;
    }
    onSave(result.draft);
    setApiKey("");
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[85vh] overflow-y-auto rounded-xl border-popover-border bg-popover sm:max-w-lg"
        data-testid="voice-channel-dialog"
      >
        <DialogHeader>
          <DialogTitle className="text-ui-lg">
            {text(editing ? "voiceInput.dialog.editTitle" : "voiceInput.dialog.addTitle")}
          </DialogTitle>
          <DialogDescription className="text-ui-sm">
            {text("voiceInput.dialog.description")}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label className="text-ui-sm">{text("voiceInput.dialog.scopeLabel")}</Label>
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-surface p-0.5">
              {(["local", "remote"] as const).map((scope) => {
                const active = scope === "local" ? kind === "local" : kind !== "local";
                return (
                  <Button
                    key={scope}
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-pressed={active}
                    data-testid={`voice-kind-${scope}`}
                    className={cn(
                      "rounded-md text-ui-sm",
                      active && "bg-selected font-medium text-foreground",
                    )}
                    onClick={() =>
                      setKind((prev) =>
                        scope === "local" ? "local" : prev === "local" ? "funasr" : prev,
                      )
                    }
                  >
                    {text(
                      scope === "local"
                        ? "voiceInput.dialog.scopeLocal"
                        : "voiceInput.dialog.scopeRemote",
                    )}
                  </Button>
                );
              })}
            </div>
          </div>

          {kind !== "local" ? (
            <div className="space-y-2">
              <Label className="text-ui-sm">{text("voiceInput.dialog.remoteTypeLabel")}</Label>
              <div className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-surface p-0.5">
                {(["funasr", "aiProvider"] as const).map((remoteKind) => (
                  <Button
                    key={remoteKind}
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-pressed={kind === remoteKind}
                    data-testid={
                      remoteKind === "funasr" ? "voice-remote-funasr" : "voice-remote-ai"
                    }
                    className={cn(
                      "rounded-md text-ui-sm",
                      kind === remoteKind && "bg-selected font-medium text-foreground",
                    )}
                    onClick={() => setKind(remoteKind)}
                  >
                    {text(
                      remoteKind === "funasr"
                        ? "voiceInput.dialog.remoteFunAsr"
                        : "voiceInput.dialog.remoteAiProvider",
                    )}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor={nameId} className="text-ui-sm">
              {text("voiceInput.dialog.nameLabel")}
            </Label>
            <Input
              id={nameId}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setErrors((prev) => ({ ...prev, name: undefined }));
              }}
              placeholder={text("voiceInput.dialog.namePlaceholder")}
              data-testid="voice-channel-name-input"
              className="text-ui-base [@media(hover:none)_and_(pointer:coarse)]:text-mobile-input-safe"
            />
            {errors.name ? <p className="text-ui-xs text-destructive">{errors.name}</p> : null}
          </div>

          {kind === "funasr" ? (
            <div className="space-y-1.5">
              <Label htmlFor={urlId} className="text-ui-sm">
                {text("voiceInput.dialog.funasrUrlLabel")}
              </Label>
              <Input
                id={urlId}
                value={funasrUrl}
                onChange={(event) => {
                  setFunasrUrl(event.target.value);
                  setErrors((prev) => ({ ...prev, url: undefined }));
                }}
                placeholder={text("voiceInput.dialog.funasrUrlPlaceholder")}
                data-testid="voice-channel-url-input"
                className="font-mono text-ui-base [@media(hover:none)_and_(pointer:coarse)]:text-mobile-input-safe"
              />
              <p className="text-ui-xs leading-5 text-foreground-subtle">
                {text("voiceInput.dialog.funasrUrlHint")}
              </p>
              {errors.url ? (
                <p className="text-ui-xs text-destructive" data-testid="voice-channel-url-error">
                  {errors.url}
                </p>
              ) : null}
            </div>
          ) : null}

          {kind === "local" ? (
            <div className="space-y-1.5">
              <Label className="text-ui-sm">{text("voiceInput.dialog.localModelLabel")}</Label>
              <Select value={localModelId} onValueChange={setLocalModelId}>
                <SelectTrigger className="w-full" data-testid="voice-local-model-select">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {createDefaultLocalModels().map((entry) => (
                    <SelectItem key={entry.id} value={entry.id}>
                      {entry.name} ({entry.compressedSizeMb} MB)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-ui-xs leading-5 text-foreground-subtle">
                {text("voiceInput.dialog.localModelHint")}
              </p>
            </div>
          ) : null}

          {kind === "aiProvider" ? (
            <VoiceAiProviderFields
              aiMode={aiMode}
              providerId={providerId}
              existingProviders={existingProviders}
              apiBaseUrl={apiBaseUrl}
              apiKey={apiKey}
              showApiKey={showApiKey}
              credentialConfigured={Boolean(editing?.aiProvider?.credentialConfigured)}
              transcriptionModel={transcriptionModel}
              errors={errors}
              onAiModeChange={setAiMode}
              onProviderIdChange={(val) => {
                setProviderId(val);
                setErrors((prev) => ({ ...prev, provider: undefined }));
              }}
              onApiBaseUrlChange={(val) => {
                setApiBaseUrl(val);
                setErrors((prev) => ({ ...prev, url: undefined }));
              }}
              onApiKeyChange={setApiKey}
              onToggleShowApiKey={() => setShowApiKey((prev) => !prev)}
              onTranscriptionModelChange={(val) => {
                setTranscriptionModel(val);
                setErrors((prev) => ({ ...prev, model: undefined }));
              }}
            />
          ) : null}

          <div className="space-y-2.5 rounded-lg border border-border/80 bg-surface/40 p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-ui-sm font-medium text-foreground">
                  {text("voiceInput.dialog.allowFallbackLabel")}
                </p>
                <p className="mt-0.5 text-ui-xs leading-5 text-foreground-subtle">
                  {text("voiceInput.dialog.allowFallbackDescription")}
                </p>
              </div>
              <Switch
                checked={allowAsFallback}
                aria-label={text("voiceInput.dialog.allowFallbackLabel")}
                onCheckedChange={setAllowAsFallback}
              />
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2.5">
              <p className="text-ui-sm font-medium text-foreground">
                {text("voiceInput.dialog.enabledLabel")}
              </p>
              <Switch
                checked={enabled && (!isRemote || remoteConsentAccepted)}
                disabled={isRemote && !remoteConsentAccepted}
                aria-label={text("voiceInput.dialog.enabledLabel")}
                onCheckedChange={setEnabled}
              />
            </div>
          </div>

          {isRemote ? (
            <VoiceRemoteConsentBox
              recipientPreview={recipientPreview}
              accepted={remoteConsentAccepted}
              onAcceptedChange={setRemoteConsentAccepted}
            />
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {text("voiceInput.dialog.cancel")}
            </Button>
            <Button type="submit" data-testid="voice-channel-save">
              {text("voiceInput.dialog.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
