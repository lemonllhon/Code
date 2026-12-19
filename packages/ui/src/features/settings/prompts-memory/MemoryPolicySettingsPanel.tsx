import { CircleHelp } from "lucide-react";
import {
  TID_SETTINGS_SESSION_RECALL_HELP,
  TID_SETTINGS_SESSION_RECALL_SWITCH,
} from "@lcode/shared";
import { Switch } from "@/components/ui/switch.js";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip.js";
import { SettingsGroupCard, SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import {
  SettingsEmptyState,
  SettingsStatusBadge,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { MemoryStorageLocationControl } from "./MemoryStorageLocationControl.js";
import type {
  MemoryStorageChangeResult,
  MemoryStorageLocation,
} from "./hooks/useMemoryStorageSettings.js";

export function MemoryPolicySettingsPanel({
  memoryObservationEnabled,
  onMemoryObservationEnabledChange,
  memoryStorageLocation,
  memoryStorageLocationLoading,
  onMemoryStorageLocationChange,
  projectMemoryViewerAvailable,
  sessionRecallEnabled,
  onSessionRecallEnabledChange,
  composerPredictionsEnabled,
  onComposerPredictionsEnabledChange,
}: {
  memoryObservationEnabled: boolean;
  onMemoryObservationEnabledChange?: (enabled: boolean) => Promise<void>;
  memoryStorageLocation: MemoryStorageLocation;
  memoryStorageLocationLoading: boolean;
  onMemoryStorageLocationChange: (
    location: MemoryStorageLocation,
  ) => Promise<MemoryStorageChangeResult>;
  projectMemoryViewerAvailable: boolean;
  sessionRecallEnabled: boolean;
  onSessionRecallEnabledChange: (enabled: boolean) => Promise<void>;
  composerPredictionsEnabled: boolean;
  onComposerPredictionsEnabledChange?: (enabled: boolean) => Promise<unknown>;
}) {
  const { intl } = useLCodeIntl();

  return (
    <div className="space-y-4">
      <SettingsGroupCard>
        <SettingsRow
          label={
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <span>{intl.formatMessage({ id: "settings.memory.observation.label" })}</span>
              <SettingsStatusBadge tone="success" shape="pill">
                {intl.formatMessage({ id: "settings.memory.observation.defaultBadge" })}
              </SettingsStatusBadge>
            </span>
          }
          description={intl.formatMessage({ id: "settings.memory.observation.description" })}
          control={
            <Switch
              aria-label={intl.formatMessage({ id: "settings.memory.observation.label" })}
              checked={memoryObservationEnabled}
              disabled={!onMemoryObservationEnabledChange}
              data-testid="settings-memory-observation-switch"
              onCheckedChange={(checked) => {
                void onMemoryObservationEnabledChange?.(checked);
              }}
            />
          }
        />
        <MemoryStorageLocationControl
          location={memoryStorageLocation}
          disabled={!projectMemoryViewerAvailable || memoryStorageLocationLoading}
          onChange={onMemoryStorageLocationChange}
        />
        <SettingsRow
          label={
            <span className="inline-flex items-center gap-1.5">
              {intl.formatMessage({ id: "settings.memory.sessionRecall" })}
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label={intl.formatMessage({
                        id: "settings.memory.sessionRecallHelpLabel",
                      })}
                      className="inline-flex size-5 items-center justify-center rounded-md text-foreground-subtle outline-none transition-colors hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-border-hover"
                      data-testid={TID_SETTINGS_SESSION_RECALL_HELP}
                    >
                      <CircleHelp aria-hidden="true" className="size-3.5" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent sideOffset={6}>
                    {intl.formatMessage({ id: "settings.memory.sessionRecallHelp" })}
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </span>
          }
          description={intl.formatMessage({
            id: "settings.memory.sessionRecallDescription",
          })}
          control={
            <Switch
              aria-label={intl.formatMessage({ id: "settings.memory.sessionRecall" })}
              checked={sessionRecallEnabled}
              data-testid={TID_SETTINGS_SESSION_RECALL_SWITCH}
              onCheckedChange={(checked) => {
                void onSessionRecallEnabledChange(checked);
              }}
            />
          }
        />
        <SettingsRow
          label={intl.formatMessage({ id: "settings.composerPredictions" })}
          description={intl.formatMessage({ id: "settings.composerPredictionsDescription" })}
          control={
            <Switch
              aria-label={intl.formatMessage({ id: "settings.composerPredictions" })}
              data-testid="settings-composer-predictions"
              checked={composerPredictionsEnabled}
              disabled={!onComposerPredictionsEnabledChange}
              onCheckedChange={(enabled) => {
                void onComposerPredictionsEnabledChange?.(enabled);
              }}
            />
          }
        />
      </SettingsGroupCard>

      {!projectMemoryViewerAvailable ? (
        <SettingsEmptyState
          description={intl.formatMessage({ id: "settings.memory.viewer.localOnly" })}
        />
      ) : null}
    </div>
  );
}
