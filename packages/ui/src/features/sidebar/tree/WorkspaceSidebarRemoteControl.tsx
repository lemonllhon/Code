import { TID_FOOTER_REMOTE_CONTROL_BUTTON } from "@lcode/shared";
import { CircleAlert, MonitorSmartphone, RefreshCw, Smartphone, SmartphoneNfc } from "lucide-react";
import { cn } from "@/shared/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { usePlatform } from "@/shared/hooks/usePlatform.js";
import { useRemoteControl } from "@/features/settings/remote-control/hooks/useRemoteControl.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  MobileRemoteControlPanel,
  type RemoteControlMirrorWorkspace,
} from "@/features/settings/remote-control/MobileRemoteControlPanel.js";
import type { RemotePairingPhase } from "@/features/settings/remote-control/remoteControlBridge.js";

export interface WorkspaceSidebarRemoteControlProps {
  mirrorWorkspace?: RemoteControlMirrorWorkspace;
  onOpenSettings?: () => void;
}

type FooterStatus = RemotePairingPhase | "unknown" | "disabled" | "enabled";

function resolveStatus(
  enabled: boolean | undefined,
  phase: RemotePairingPhase | undefined,
): FooterStatus {
  // Active state comes from Main pushes, which can arrive before the config read.
  if (phase && phase !== "stopped") return phase;
  if (enabled === false) return "disabled";
  if (phase) return phase;
  return enabled ? "enabled" : "unknown";
}

const STATUS_ICONS = {
  unknown: [Smartphone, "text-foreground-subtle"],
  disabled: [Smartphone, "text-foreground-subtle"],
  enabled: [Smartphone, "text-foreground"],
  waiting: [SmartphoneNfc, "text-warning"],
  pairing: [SmartphoneNfc, "text-warning"],
  bridged: [MonitorSmartphone, "text-success"],
  reconnecting: [RefreshCw, "text-warning motion-safe:animate-spin"],
  stopped: [Smartphone, "text-foreground-subtle"],
  error: [CircleAlert, "text-destructive"],
} as const satisfies Record<FooterStatus, readonly [typeof Smartphone, string]>;

export function WorkspaceSidebarRemoteControl(props: WorkspaceSidebarRemoteControlProps) {
  const { intl } = useLCodeIntl();
  const remote = useRemoteControl(usePlatform());
  const status = resolveStatus(remote.config?.enabled, remote.pairing?.state);
  const [Icon, iconClass] = STATUS_ICONS[status];
  const onlineDevices = (remote.pairing?.connections ?? []).filter((item) => item.connected);
  const pendingCount = (
    remote.pairing?.pendingDevices ??
    (remote.pairing?.pendingDevice ? [remote.pairing.pendingDevice] : [])
  ).length;
  const label =
    pendingCount > 0
      ? intl.formatMessage({ id: "remoteControl.quick.pendingDevices" }, { count: pendingCount })
      : onlineDevices.length > 0
        ? intl.formatMessage(
            { id: "remoteControl.quick.connectedDevices" },
            {
              names: onlineDevices
                .map(
                  (item) =>
                    item.deviceName?.trim() ||
                    intl.formatMessage({ id: "settings.remoteControl.pairing.unknownDevice" }),
                )
                .join("、"),
            },
          )
        : intl.formatMessage(
            { id: "remoteControl.quick.statusLabel" },
            { status: intl.formatMessage({ id: `remoteControl.quick.status.${status}` }) },
          );

  return (
    <Popover>
      <ControlHintTooltip title={label}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-lg"
            className="relative"
            data-testid={TID_FOOTER_REMOTE_CONTROL_BUTTON}
            aria-label={label}
          >
            <Icon aria-hidden="true" className={cn("size-4", iconClass)} />
            {pendingCount > 0 ? (
              <span
                aria-hidden="true"
                data-testid="footer-remote-control-pending-dot"
                className="absolute top-1.5 right-1.5 size-2 rounded-full bg-warning"
              />
            ) : onlineDevices.length > 0 ? (
              <span
                aria-hidden="true"
                data-testid="footer-remote-control-online-badge"
                className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-success px-1 text-ui-xs leading-none font-semibold text-primary-foreground"
              >
                {onlineDevices.length}
              </span>
            ) : null}
          </Button>
        </PopoverTrigger>
      </ControlHintTooltip>
      {/* footer 贴屏幕底边：向上弹出；宽度收到视口内，224px 二维码可完整容纳。 */}
      <PopoverContent side="top" align="start" className="w-[min(92vw,400px)] p-0">
        <MobileRemoteControlPanel remote={remote} {...props} />
      </PopoverContent>
    </Popover>
  );
}
