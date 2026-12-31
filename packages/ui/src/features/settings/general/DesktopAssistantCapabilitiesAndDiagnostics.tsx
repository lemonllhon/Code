import { useMemo } from "react";
import {
  LCODE_CUA_OFFICIAL_PLUGIN_ID,
  type DesktopAssistantComponentManageRequest,
  type DesktopAssistantRuntimeSnapshot,
} from "@lcode/shared";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useVoiceInputStore } from "@/features/voice-input/model/voiceInputStore.js";
import { resolveVoicePrioritySummary } from "@/features/voice-input/model/voiceInputDefaults.js";
import { navigateToVoiceInputSettings } from "@/features/voice-input/model/voiceInputNavigation.js";
import { usePluginManagementStore } from "@/features/settings/plugins-mcp/store/pluginManagementStore.js";
import {
  setPendingSettingsSectionIntent,
  type SettingsSectionId,
} from "@/features/settings/shell/model/settingsNavigation.js";
import { SettingsGroupCard, SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import { DesktopAssistantDiagnosticsCard } from "./DesktopAssistantDiagnosticsCard.js";

export function DesktopAssistantCapabilitiesAndDiagnostics({
  snapshot,
  supported,
  checkingComponent,
  managingComponent = false,
  onRecheckComponent,
  onManageComponent,
  onSelectSection,
}: {
  snapshot: DesktopAssistantRuntimeSnapshot | null;
  supported: boolean;
  checkingComponent: boolean;
  managingComponent?: boolean;
  onRecheckComponent: () => void;
  onManageComponent?: (request: DesktopAssistantComponentManageRequest) => void;
  onSelectSection?: (section: SettingsSectionId) => void;
}) {
  const { intl } = useLCodeIntl();
  const { settings } = useSettings();
  const voiceChannels = useVoiceInputStore((state) => state.channels);
  const voiceModels = useVoiceInputStore((state) => state.localModels);
  const plugins = usePluginManagementStore((state) => state.plugins);

  const voiceSummary = useMemo(
    () => resolveVoicePrioritySummary(voiceChannels, voiceModels),
    [voiceChannels, voiceModels],
  );
  const voiceEnabled = settings?.voiceInputEnabled === true;
  const cuaEnabled = plugins.find((p) => p.id === LCODE_CUA_OFFICIAL_PLUGIN_ID)?.enabled ?? false;

  const navigateSection = (section: SettingsSectionId) => {
    setPendingSettingsSectionIntent(section);
    onSelectSection?.(section);
  };

  const openVoiceCard = () => {
    navigateToVoiceInputSettings();
    onSelectSection?.("configuration");
  };

  const voiceReadout = !voiceEnabled
    ? intl.formatMessage({ id: "settings.desktopAssistant.cap.voice.disabled" })
    : !voiceSummary.effectivePrimary
      ? intl.formatMessage({ id: "settings.desktopAssistant.cap.voice.unconfigured" })
      : voiceSummary.effectiveCandidates.length > 1
        ? intl.formatMessage(
            { id: "settings.desktopAssistant.cap.voice.ready" },
            {
              primary: voiceSummary.effectivePrimary.name,
              fallbacks: voiceSummary.effectiveCandidates.length - 1,
            },
          )
        : intl.formatMessage(
            { id: "settings.desktopAssistant.cap.voice.readyNoFallback" },
            { primary: voiceSummary.effectivePrimary.name },
          );

  const manageLabel = intl.formatMessage({ id: "settings.desktopAssistant.action.manage" });

  return (
    <>
      <SettingsGroupCard
        title={intl.formatMessage({ id: "settings.desktopAssistant.group.capabilities.title" })}
        description={intl.formatMessage({
          id: "settings.desktopAssistant.group.capabilities.description",
        })}
      >
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.cap.model.title" })}
          description={intl.formatMessage({ id: "settings.desktopAssistant.cap.model.default" })}
          control={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => navigateSection("modelProvider")}
            >
              <span>{manageLabel}</span>
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </Button>
          }
        />
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.cap.voice.title" })}
          description={voiceReadout}
          control={
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="desktop-assistant-manage-voice"
              onClick={openVoiceCard}
            >
              <span>{manageLabel}</span>
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </Button>
          }
        />
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.cap.cua.title" })}
          description={intl.formatMessage({
            id: cuaEnabled
              ? "settings.desktopAssistant.cap.cua.enabled"
              : "settings.desktopAssistant.cap.cua.disabled",
          })}
          control={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => navigateSection("computerUse")}
            >
              <span>{manageLabel}</span>
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </Button>
          }
        />
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.cap.browser.title" })}
          description={intl.formatMessage({ id: "settings.desktopAssistant.cap.browser.summary" })}
          control={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => navigateSection("browser")}
            >
              <span>{manageLabel}</span>
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </Button>
          }
        />
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.cap.shortcuts.title" })}
          description={intl.formatMessage({
            id: "settings.desktopAssistant.cap.shortcuts.summary",
          })}
          control={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => navigateSection("shortcuts")}
            >
              <span>{manageLabel}</span>
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </Button>
          }
        />
      </SettingsGroupCard>

      <DesktopAssistantDiagnosticsCard
        snapshot={snapshot}
        supported={supported}
        checkingComponent={checkingComponent}
        managingComponent={managingComponent}
        onRecheckComponent={onRecheckComponent}
        onManageComponent={onManageComponent}
      />
    </>
  );
}
