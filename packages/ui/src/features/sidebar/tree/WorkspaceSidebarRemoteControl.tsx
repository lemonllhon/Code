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
  const label = intl.formatMessage(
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
            data-testid={TID_FOOTER_REMOTE_CONTROL_BUTTON}
            aria-label={label}
          >
            <Icon aria-hidden="true" className={cn("size-4", iconClass)} />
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
