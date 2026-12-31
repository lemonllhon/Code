import {
  type DesktopAssistantComponentManageRequest,
  type DesktopAssistantPlacement,
  type DesktopAssistantProgressDetail,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { toast } from "@/components/ui/toast.js";
import { usePlatform } from "@/shared/hooks/usePlatform.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useDesktopAssistant } from "@/features/desktop-assistant/useDesktopAssistant.js";
import type { SettingsSectionId } from "@/features/settings/shell/model/settingsNavigation.js";
import { SettingsGroupCard, SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import { DesktopAssistantCapabilitiesAndDiagnostics } from "./DesktopAssistantCapabilitiesAndDiagnostics.js";
import { DesktopAssistantModelRow } from "./DesktopAssistantModelRow.js";

export interface DesktopAssistantSectionProps {
  workspacePath?: string | null;
  workspaceIdentity?: string;
  remoteSessionId?: string | null;
  activeTaskId?: string | null;
  onSelectSection?: (section: SettingsSectionId) => void;
}

const PLACEMENTS: readonly DesktopAssistantPlacement[] = ["top", "bottom", "floating"];
const DETAIL_MODES: readonly DesktopAssistantProgressDetail[] = ["compact", "detailed"];

export function DesktopAssistantSection({
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  onSelectSection,
}: DesktopAssistantSectionProps) {
  const { intl } = useLCodeIntl();
  const platform = usePlatform();
  const assistant = useDesktopAssistant(platform);

  const instanceStatus = assistant.snapshot?.status ?? "stopped";
  const instanceLabel =
    instanceStatus === "running" && assistant.snapshot?.pid
      ? intl.formatMessage(
          { id: "settings.desktopAssistant.instance.running" },
          { pid: assistant.snapshot.pid },
        )
      : intl.formatMessage({ id: `settings.desktopAssistant.instance.${instanceStatus}` });

  const handleLaunchFromSettings = async () => {
    // 独立桌面助手不再绑定主窗口工作区或会话，在任意（含远端）标签页下均可直接唤起。
    const result = await assistant.openAssistant({});
    if (result.ok) {
      toast(
        intl.formatMessage({
          id: result.reused ? "desktopAssistant.toast.rebound" : "desktopAssistant.toast.opened",
        }),
      );
      return;
    }
    toast(
      intl.formatMessage(
        { id: "desktopAssistant.toast.launchFailed" },
        { error: result.errorMessage ?? result.errorCode ?? "unknown" },
      ),
      { variant: "warning" },
    );
  };

  const handleManageComponent = async (request: DesktopAssistantComponentManageRequest) => {
    const result = await assistant.manageComponent(request);
    if (!result) return;
    if (result.status === "applied") {
      toast(intl.formatMessage({ id: "desktopAssistant.toast.componentApplied" }));
      return;
    }
    if (result.status === "deferred_busy") {
      toast(intl.formatMessage({ id: "desktopAssistant.toast.componentDeferred" }), {
        variant: "warning",
      });
      return;
    }
    if (result.status === "rolled_back") {
      toast(intl.formatMessage({ id: "desktopAssistant.toast.componentRolledBack" }), {
        variant: "warning",
      });
      return;
    }
    toast(
      intl.formatMessage(
        { id: "desktopAssistant.toast.componentFailed" },
        { reason: result.reasonCode ?? result.errorMessage ?? "unknown" },
      ),
      { variant: "warning" },
    );
  };

  const handleRecoverBounds = async () => {
    const next = await assistant.recoverBounds();
    if (next) {
      toast(intl.formatMessage({ id: "desktopAssistant.toast.boundsRecovered" }));
    }
  };

  return (
    <div className="space-y-6" data-testid="desktop-assistant-settings-section">
      <p className="text-ui-sm leading-5 text-foreground-subtle">
        {intl.formatMessage({ id: "settings.desktopAssistant.subtitle" })}
      </p>

      <SettingsGroupCard
        title={intl.formatMessage({ id: "settings.desktopAssistant.group.display.title" })}
        description={intl.formatMessage({
          id: "settings.desktopAssistant.group.display.description",
        })}
      >
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.enabled.title" })}
          description={intl.formatMessage({ id: "settings.desktopAssistant.enabled.description" })}
          control={
            <Switch
              checked={assistant.preferences.enabled}
              disabled={assistant.savingPreferences}
              aria-label={intl.formatMessage({ id: "settings.desktopAssistant.enabled.title" })}
              onCheckedChange={(checked) => void assistant.updatePreferences({ enabled: checked })}
            />
          }
        />
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.showSidebar.title" })}
          description={intl.formatMessage({
            id: "settings.desktopAssistant.showSidebar.description",
          })}
          control={
            <Switch
              checked={assistant.preferences.showSidebarEntry}
              disabled={assistant.savingPreferences}
              aria-label={intl.formatMessage({ id: "settings.desktopAssistant.showSidebar.title" })}
              onCheckedChange={(checked) =>
                void assistant.updatePreferences({ showSidebarEntry: checked })
              }
            />
          }
        />
        <DesktopAssistantModelRow
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
          remoteSessionId={remoteSessionId}
          modelSelection={assistant.preferences.modelSelection}
          disabled={assistant.savingPreferences}
          onChange={(modelSelection) => void assistant.updatePreferences({ modelSelection })}
          onSelectSection={onSelectSection}
        />
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.placement.title" })}
          description={
            assistant.snapshot?.boundsRecovered
              ? intl.formatMessage({ id: "settings.desktopAssistant.bounds.recoveredNotice" })
              : intl.formatMessage({ id: "settings.desktopAssistant.placement.description" })
          }
          controlLayout="wide"
          control={
            <div className="flex flex-wrap items-center gap-1.5">
              {PLACEMENTS.map((placement) => (
                <Button
                  key={placement}
                  type="button"
                  size="sm"
                  variant={assistant.preferences.placement === placement ? "default" : "outline"}
                  disabled={assistant.savingPreferences}
                  onClick={() => void assistant.updatePreferences({ placement })}
                >
                  {intl.formatMessage({ id: `settings.desktopAssistant.placement.${placement}` })}
                </Button>
              ))}
              {assistant.supported ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={assistant.recoveringBounds}
                  data-testid="desktop-assistant-recover-bounds"
                  onClick={() => void handleRecoverBounds()}
                >
                  {intl.formatMessage({ id: "settings.desktopAssistant.bounds.recover" })}
                </Button>
              ) : null}
            </div>
          }
        />
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.alwaysOnTop.title" })}
          description={intl.formatMessage({
            id: "settings.desktopAssistant.alwaysOnTop.description",
          })}
          control={
            <Switch
              checked={assistant.preferences.alwaysOnTop}
              disabled={assistant.savingPreferences}
              aria-label={intl.formatMessage({ id: "settings.desktopAssistant.alwaysOnTop.title" })}
              onCheckedChange={(checked) =>
                void assistant.updatePreferences({ alwaysOnTop: checked })
              }
            />
          }
        />
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.detail.title" })}
          description={intl.formatMessage({ id: "settings.desktopAssistant.detail.description" })}
          control={
            <div className="flex flex-wrap items-center gap-1.5">
              {DETAIL_MODES.map((mode) => (
                <Button
                  key={mode}
                  type="button"
                  size="sm"
                  variant={assistant.preferences.progressDetail === mode ? "default" : "outline"}
                  disabled={assistant.savingPreferences}
                  onClick={() => void assistant.updatePreferences({ progressDetail: mode })}
                >
                  {intl.formatMessage({ id: `settings.desktopAssistant.detail.${mode}` })}
                </Button>
              ))}
            </div>
          }
        />
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.voiceAutoSubmit.title" })}
          description={intl.formatMessage({
            id: "settings.desktopAssistant.voiceAutoSubmit.description",
          })}
          control={
            <Switch
              checked={assistant.preferences.voiceAutoSubmit}
              disabled={assistant.savingPreferences}
              aria-label={intl.formatMessage({
                id: "settings.desktopAssistant.voiceAutoSubmit.title",
              })}
              onCheckedChange={(checked) =>
                void assistant.updatePreferences({ voiceAutoSubmit: checked })
              }
            />
          }
        />
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.smoothActionMode.title" })}
          description={intl.formatMessage({
            id: "settings.desktopAssistant.smoothActionMode.description",
          })}
          control={
            <Switch
              checked={assistant.preferences.smoothActionMode}
              disabled={assistant.savingPreferences}
              aria-label={intl.formatMessage({
                id: "settings.desktopAssistant.smoothActionMode.title",
              })}
              onCheckedChange={(checked) =>
                void assistant.updatePreferences({ smoothActionMode: checked })
              }
            />
          }
        />
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.vadSilenceAutoStop.title" })}
          description={intl.formatMessage({
            id: "settings.desktopAssistant.vadSilenceAutoStop.description",
          })}
          control={
            <Switch
              checked={assistant.preferences.vadSilenceAutoStop}
              disabled={assistant.savingPreferences}
              aria-label={intl.formatMessage({
                id: "settings.desktopAssistant.vadSilenceAutoStop.title",
              })}
              onCheckedChange={(checked) =>
                void assistant.updatePreferences({ vadSilenceAutoStop: checked })
              }
            />
          }
        />
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.overlayEnabled.title" })}
          description={intl.formatMessage({
            id: "settings.desktopAssistant.overlayEnabled.description",
          })}
          control={
            <Switch
              checked={assistant.preferences.overlayEnabled}
              disabled={assistant.savingPreferences}
              aria-label={intl.formatMessage({
                id: "settings.desktopAssistant.overlayEnabled.title",
              })}
              onCheckedChange={(checked) =>
                void assistant.updatePreferences({ overlayEnabled: checked })
              }
            />
          }
        />
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.instance.title" })}
          description={instanceLabel}
          controlLayout="wide"
          control={
            <div className="flex flex-wrap items-center gap-2">
              {instanceStatus === "running" ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void assistant.closeAssistant()}
                >
                  {intl.formatMessage({ id: "settings.desktopAssistant.action.close" })}
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                disabled={
                  !assistant.preferences.enabled || assistant.opening || !assistant.supported
                }
                onClick={() => void handleLaunchFromSettings()}
              >
                {intl.formatMessage({
                  id:
                    instanceStatus === "running"
                      ? "settings.desktopAssistant.action.focus"
                      : "settings.desktopAssistant.action.open",
                })}
              </Button>
            </div>
          }
        />
      </SettingsGroupCard>

      <DesktopAssistantCapabilitiesAndDiagnostics
        snapshot={assistant.snapshot}
        supported={assistant.supported}
        checkingComponent={assistant.checkingComponent}
        managingComponent={assistant.managingComponent}
        onRecheckComponent={() => void assistant.checkComponent()}
        onManageComponent={(req) => void handleManageComponent(req)}
        onSelectSection={onSelectSection}
      />
    </div>
  );
}
