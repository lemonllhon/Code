import type {
  DesktopAssistantComponentManageRequest,
  DesktopAssistantDegradationReason,
  DesktopAssistantRuntimeSnapshot,
} from "@lcode/shared";
import { RefreshCw, RotateCcw, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import {
  SettingsBadge,
  SettingsGroupCard,
  SettingsRow,
} from "@/features/settings/shell/SettingsPageParts.js";
import { StatusDot, type StatusDotTone } from "@/features/settings/shell/StatusDot.js";

const DEGRADATION_MESSAGE_IDS: Record<DesktopAssistantDegradationReason, string> = {
  native_window_unavailable: "settings.desktopAssistant.degradation.native_window_unavailable",
  wayland_pointer_restricted: "settings.desktopAssistant.degradation.wayland_pointer_restricted",
  wayland_positioning_restricted:
    "settings.desktopAssistant.degradation.wayland_positioning_restricted",
  screen_recording_denied: "settings.desktopAssistant.degradation.screen_recording_denied",
  accessibility_denied: "settings.desktopAssistant.degradation.accessibility_denied",
  helper_legacy_incompatible: "settings.desktopAssistant.degradation.helper_legacy_incompatible",
  shortcut_conflict: "settings.desktopAssistant.degradation.shortcut_conflict",
  component_missing: "settings.desktopAssistant.degradation.component_missing",
  component_incompatible: "settings.desktopAssistant.degradation.component_incompatible",
  push_to_talk_degraded_to_toggle:
    "settings.desktopAssistant.degradation.push_to_talk_degraded_to_toggle",
};

export function DesktopAssistantDiagnosticsCard({
  snapshot,
  supported,
  checkingComponent,
  managingComponent,
  onRecheckComponent,
  onManageComponent,
}: {
  snapshot: DesktopAssistantRuntimeSnapshot | null;
  supported: boolean;
  checkingComponent: boolean;
  managingComponent: boolean;
  onRecheckComponent: () => void;
  onManageComponent?: (request: DesktopAssistantComponentManageRequest) => void;
}) {
  const { intl } = useLCodeIntl();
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

  const lifecycle = snapshot?.componentLifecycle;
  const sizeKb =
    lifecycle?.binarySizeBytes !== undefined
      ? Math.max(1, Math.round(lifecycle.binarySizeBytes / 1024))
      : undefined;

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

  const caps = snapshot?.platformCapabilities;
  const degradations = caps?.degradationReasons ?? [];
  const metrics = snapshot?.metrics;
  const naLabel = intl.formatMessage({ id: "settings.desktopAssistant.metrics.na" });
  const fmtMs = (value?: number) =>
    value !== undefined
      ? intl.formatMessage({ id: "settings.desktopAssistant.diagnostics.duration" }, { ms: value })
      : naLabel;

  return (
    <SettingsGroupCard
      title={intl.formatMessage({ id: "settings.desktopAssistant.group.diagnostics.title" })}
      description={intl.formatMessage({
        id: "settings.desktopAssistant.group.diagnostics.description",
      })}
    >
      <SettingsRow
        label={intl.formatMessage({ id: "settings.desktopAssistant.component.title" })}
        description={
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <StatusDot tone={componentTone} />
            <span>{componentLabel}</span>
            {sizeKb !== undefined ? (
              <SettingsBadge>
                {intl.formatMessage(
                  { id: "settings.desktopAssistant.component.sizeKb" },
                  { kb: sizeKb },
                )}
              </SettingsBadge>
            ) : null}
            {lifecycle?.deferredWhileBusy ? (
              <SettingsBadge>
                {intl.formatMessage({ id: "settings.desktopAssistant.component.deferredBusy" })}
              </SettingsBadge>
            ) : null}
          </span>
        }
        controlLayout="wide"
        control={
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={checkingComponent || managingComponent || !supported}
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
            {onManageComponent ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={managingComponent || !supported}
                data-testid="desktop-assistant-repair-component"
                onClick={() => onManageComponent({ action: "repair" })}
              >
                <Wrench className="size-3.5" aria-hidden="true" />
                <span>
                  {intl.formatMessage({
                    id: managingComponent
                      ? "settings.desktopAssistant.component.managing"
                      : "settings.desktopAssistant.component.repair",
                  })}
                </span>
              </Button>
            ) : null}
            {onManageComponent && lifecycle?.rollbackAvailable ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={managingComponent || !supported}
                data-testid="desktop-assistant-rollback-component"
                onClick={() => onManageComponent({ action: "rollback" })}
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                <span>
                  {intl.formatMessage({ id: "settings.desktopAssistant.component.rollback" })}
                </span>
              </Button>
            ) : null}
          </div>
        }
      />

      {caps ? (
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.platform.title" })}
          description={
            <div className="space-y-1">
              <div>
                {intl.formatMessage(
                  { id: "settings.desktopAssistant.platform.summary" },
                  { os: caps.platform, arch: caps.arch, displayServer: caps.displayServer },
                )}
              </div>
              {degradations.length === 0 ? (
                <div>
                  {intl.formatMessage({ id: "settings.desktopAssistant.platform.fullReady" })}
                </div>
              ) : (
                <ul
                  className="space-y-0.5 text-ui-xs text-amber-600 dark:text-amber-400"
                  data-testid="desktop-assistant-degradations"
                >
                  {degradations.map((reason) => (
                    <li key={reason}>
                      {intl.formatMessage({ id: DEGRADATION_MESSAGE_IDS[reason] })}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          }
          control={<SettingsBadge>{caps.displayServer}</SettingsBadge>}
        />
      ) : null}

      <SettingsRow
        label={intl.formatMessage({ id: "settings.desktopAssistant.ownerWindow.title" })}
        description={`${ownerWindowLabel} · ${leaseLabel}`}
        control={<SettingsBadge>{component?.binarySource ?? "none"}</SettingsBadge>}
      />

      {metrics ? (
        <SettingsRow
          label={intl.formatMessage({ id: "settings.desktopAssistant.metrics.title" })}
          description={intl.formatMessage(
            { id: "settings.desktopAssistant.metrics.summary" },
            {
              cold: fmtMs(metrics.coldLaunchMs),
              warm: fmtMs(metrics.warmLaunchMs),
              unknown: metrics.unknownOutcomeCount,
              timeout: metrics.timeoutCount,
            },
          )}
          control={<SettingsBadge>{lifecycle?.installedVersion ?? naLabel}</SettingsBadge>}
        />
      ) : null}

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
            <span className="text-ui-xs text-foreground-subtlest">{naLabel}</span>
          )
        }
      />
    </SettingsGroupCard>
  );
}
