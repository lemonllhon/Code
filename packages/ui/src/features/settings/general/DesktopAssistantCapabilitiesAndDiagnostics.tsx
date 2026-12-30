import { useMemo } from "react";
import { LCODE_CUA_OFFICIAL_PLUGIN_ID, type DesktopAssistantRuntimeSnapshot } from "@lcode/shared";
import { ExternalLink, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { useVoiceInputStore } from "@/features/voice-input/model/voiceInputStore.js";
import { resolveVoicePrioritySummary } from "@/features/voice-input/model/voiceInputDefaults.js";
import { navigateToVoiceInputSettings } from "@/features/voice-input/model/voiceInputNavigation.js";
import { usePluginManagementStore } from "@/features/settings/plugins-mcp/store/pluginManagementStore.js";
import {
  setPendingSettingsSectionIntent,
  type SettingsSectionId,
} from "@/features/settings/shell/model/settingsNavigation.js";
import {
  SettingsBadge,
  SettingsGroupCard,
  SettingsRow,
} from "@/features/settings/shell/SettingsPageParts.js";
import { StatusDot, type StatusDotTone } from "@/features/settings/shell/StatusDot.js";

export function DesktopAssistantCapabilitiesAndDiagnostics({
  snapshot,
  supported,
  checkingComponent,
  onRecheckComponent,
  onSelectSection,
}: {
  snapshot: DesktopAssistantRuntimeSnapshot | null;
  supported: boolean;
  checkingComponent: boolean;
  onRecheckComponent: () => void;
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

  const component = snapshot?.component;
  const componentState = component?.state ?? "missing";
  const componentTone: StatusDotTone =
    componentState === "ready"
      ? "green"
      : componentState === "incompatible" || componentState === "error"
        ? "red"
        : "amber";

  const componentLabel =
    componentState === "ready"
      ? intl.formatMessage(
          { id: "settings.desktopAssistant.component.ready" },
          { version: component?.version ?? "0.1.0", protocol: component?.protocolVersion ?? 1 },
        )
      : intl.formatMessage({ id: `settings.desktopAssistant.component.${componentState}` });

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

  const leaseHolder = snapshot?.audioLeaseHolder;
  const leaseLabel = !leaseHolder
    ? intl.formatMessage({ id: "settings.desktopAssistant.audioLease.idle" })
    : leaseHolder.ownerKind === "assistant"
      ? intl.formatMessage({ id: "settings.desktopAssistant.audioLease.assistant" })
      : intl.formatMessage({ id: "settings.desktopAssistant.audioLease.mainWindow" });

  const ownerWindowLabel =
    snapshot?.ownerWindowId != null
      ? intl.formatMessage(
          { id: "settings.desktopAssistant.ownerWindow.bound" },
          { windowId: snapshot.ownerWindowId, generation: snapshot.bindingGeneration },
        )
      : intl.formatMessage({ id: "settings.desktopAssistant.ownerWindow.unbound" });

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

      <SettingsGroupCard
        title={intl.formatMessage({ id: "settings.desktopAssistant.group.diagnostics.title" })}
        description={intl.formatMessage({
          id: "settings.desktopAssistant.group.diagnostics.description",
        })}
      >
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.component.title" })}
          description={
            <span className="inline-flex items-center gap-1.5">
              <StatusDot tone={componentTone} />
              <span>{componentLabel}</span>
            </span>
          }
          control={
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={checkingComponent || !supported}
              data-testid="desktop-assistant-recheck-component"
              onClick={onRecheckComponent}
            >
              <RefreshCw
                className={cn("size-3.5", checkingComponent && "animate-spin")}
                aria-hidden="true"
              />
              <span>
                {intl.formatMessage({
                  id: checkingComponent
                    ? "settings.desktopAssistant.component.checking"
                    : "settings.desktopAssistant.component.recheck",
                })}
              </span>
            </Button>
          }
        />
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.ownerWindow.title" })}
          description={`${ownerWindowLabel} · ${leaseLabel}`}
          control={<SettingsBadge>{component?.binarySource ?? "none"}</SettingsBadge>}
        />
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.diagnostics.title" })}
          description={
            snapshot?.diagnostics.length
              ? undefined
              : intl.formatMessage({ id: "settings.desktopAssistant.diagnostics.empty" })
          }
          controlLayout="wide"
          control={
            snapshot?.diagnostics.length ? (
              <ul className="space-y-1 text-right text-ui-xs font-mono text-foreground-subtle">
                {snapshot.diagnostics.slice(-5).map((entry, idx) => (
                  <li key={`${entry.timestamp}-${entry.code}-${idx}`}>
                    {intl.formatMessage(
                      { id: "settings.desktopAssistant.diagnostics.row" },
                      { category: entry.category, code: entry.code },
                    )}
                    {entry.durationMs !== undefined
                      ? ` · ${intl.formatMessage(
                          { id: "settings.desktopAssistant.diagnostics.duration" },
                          { ms: entry.durationMs },
                        )}`
                      : ""}
                  </li>
                ))}
              </ul>
            ) : (
              <span className="text-ui-xs text-foreground-subtlest">—</span>
            )
          }
        />
      </SettingsGroupCard>
    </>
  );
}
