import { useId } from "react";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Label } from "@/components/ui/label.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import type { VoiceAiProviderMode } from "../model/voiceInputTypes.js";

export interface VoiceExistingProviderOption {
  providerId: string;
  providerName?: string | null;
}

export function VoiceAiProviderFields({
  aiMode,
  providerId,
  existingProviders,
  apiBaseUrl,
  apiKey,
  showApiKey,
  credentialConfigured,
  transcriptionModel,
  errors,
  onAiModeChange,
  onProviderIdChange,
  onApiBaseUrlChange,
  onApiKeyChange,
  onToggleShowApiKey,
  onTranscriptionModelChange,
}: {
  aiMode: VoiceAiProviderMode;
  providerId: string;
  existingProviders: readonly VoiceExistingProviderOption[];
  apiBaseUrl: string;
  apiKey: string;
  showApiKey: boolean;
  credentialConfigured: boolean;
  transcriptionModel: string;
  errors: { apiKey?: string; url?: string; provider?: string; model?: string };
  onAiModeChange: (mode: VoiceAiProviderMode) => void;
  onProviderIdChange: (value: string) => void;
  onApiBaseUrlChange: (value: string) => void;
  onApiKeyChange: (value: string) => void;
  onToggleShowApiKey: () => void;
  onTranscriptionModelChange: (value: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const text = (id: string) => intl.formatMessage({ id });
  const apiBaseId = useId();
  const apiKeyId = useId();
  const modelId = useId();

  return (
    <div className="space-y-3">
      <SettingsNotice tone="warning">{text("voiceInput.dialog.batchOnlyNotice")}</SettingsNotice>
      <div className="space-y-2">
        <Label className="text-ui-sm">{text("voiceInput.dialog.aiModeLabel")}</Label>
        <div className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-surface p-0.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={aiMode === "existing"}
            data-testid="voice-ai-mode-existing"
            className={cn(
              "rounded-md text-ui-sm",
              aiMode === "existing" && "bg-selected font-medium text-foreground",
            )}
            onClick={() => onAiModeChange("existing")}
          >
            {text("voiceInput.dialog.aiModeExisting")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={aiMode === "standalone"}
            data-testid="voice-ai-mode-standalone"
            className={cn(
              "rounded-md text-ui-sm",
              aiMode === "standalone" && "bg-selected font-medium text-foreground",
            )}
            onClick={() => onAiModeChange("standalone")}
          >
            {text("voiceInput.dialog.aiModeStandalone")}
          </Button>
        </div>
      </div>

      {aiMode === "existing" ? (
        <div className="space-y-1.5">
          <Label className="text-ui-sm">{text("voiceInput.dialog.aiProviderLabel")}</Label>
          <Select value={providerId} onValueChange={onProviderIdChange}>
            <SelectTrigger className="w-full" data-testid="voice-ai-provider-select">
              <SelectValue placeholder={text("voiceInput.dialog.aiProviderPlaceholder")} />
            </SelectTrigger>
            <SelectContent>
              {existingProviders.map((provider) => (
                <SelectItem key={provider.providerId} value={provider.providerId}>
                  {provider.providerName || provider.providerId}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-ui-xs leading-5 text-foreground-subtle">
            {existingProviders.length > 0
              ? text("voiceInput.dialog.aiProviderRefHint")
              : text("voiceInput.dialog.aiProviderEmpty")}
          </p>
          {errors.provider ? (
            <p className="text-ui-xs text-destructive">{errors.provider}</p>
          ) : null}
        </div>
      ) : (
        <>
          <div className="space-y-1.5">
            <Label htmlFor={apiBaseId} className="text-ui-sm">
              {text("voiceInput.dialog.apiBaseUrlLabel")}
            </Label>
            <Input
              id={apiBaseId}
              value={apiBaseUrl}
              onChange={(event) => onApiBaseUrlChange(event.target.value)}
              placeholder={text("voiceInput.dialog.apiBaseUrlPlaceholder")}
              data-testid="voice-ai-base-url-input"
              className="font-mono text-ui-base [@media(hover:none)_and_(pointer:coarse)]:text-mobile-input-safe"
            />
            {errors.url ? <p className="text-ui-xs text-destructive">{errors.url}</p> : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={apiKeyId} className="text-ui-sm">
              {text("voiceInput.dialog.apiKeyLabel")}
            </Label>
            <div className="flex items-center gap-1.5">
              <Input
                id={apiKeyId}
                type={showApiKey ? "text" : "password"}
                autoComplete="off"
                value={apiKey}
                onChange={(event) => onApiKeyChange(event.target.value)}
                placeholder={text(
                  credentialConfigured
                    ? "voiceInput.dialog.apiKeyConfiguredPlaceholder"
                    : "voiceInput.dialog.apiKeyPlaceholder",
                )}
                data-testid="voice-ai-api-key-input"
                className="font-mono text-ui-base [@media(hover:none)_and_(pointer:coarse)]:text-mobile-input-safe"
              />
              <Button
                type="button"
                variant="outline"
                size="icon-md"
                aria-label={text(
                  showApiKey ? "voiceInput.dialog.apiKeyHide" : "voiceInput.dialog.apiKeyShow",
                )}
                onClick={onToggleShowApiKey}
              >
                {showApiKey ? <EyeOffIcon className="size-4" /> : <EyeIcon className="size-4" />}
              </Button>
            </div>
            {errors.apiKey ? <p className="text-ui-xs text-destructive">{errors.apiKey}</p> : null}
            <p className="text-ui-xs leading-5 text-foreground-subtle">
              {text("voiceInput.dialog.apiKeySecurityHint")}
            </p>
          </div>
        </>
      )}

      <div className="space-y-1.5">
        <Label htmlFor={modelId} className="text-ui-sm">
          {text("voiceInput.dialog.transcriptionModelLabel")}
        </Label>
        <Input
          id={modelId}
          value={transcriptionModel}
          onChange={(event) => onTranscriptionModelChange(event.target.value)}
          placeholder={text("voiceInput.dialog.transcriptionModelPlaceholder")}
          data-testid="voice-ai-model-input"
          className="font-mono text-ui-base [@media(hover:none)_and_(pointer:coarse)]:text-mobile-input-safe"
        />
        {errors.model ? <p className="text-ui-xs text-destructive">{errors.model}</p> : null}
      </div>
    </div>
  );
}
