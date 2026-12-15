import { LoaderCircle, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { StatusDot } from "@/features/settings/shell/StatusDot.js";
import { formatRemoteClientKindLabel } from "./remoteControlClientKindLabel.js";
import type { RemotePairingStateEvent } from "./remoteControlBridge.js";

export function RemotePairingConnectionsList({
  connections,
  deviceActionPendingId,
  onDisconnectDevice,
}: {
  connections: NonNullable<RemotePairingStateEvent["connections"]>;
  deviceActionPendingId?: string | null;
  onDisconnectDevice?: (deviceId: string) => Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  if (!connections.length) return null;

  return (
    <ul className="space-y-2" data-testid="remote-control-connections">
      {connections.map((device) => {
        const kindBadge = formatRemoteClientKindLabel(device.clientKind, intl);
        const disconnecting = deviceActionPendingId === device.deviceId;
        return (
          <li
            key={device.deviceId}
            className="flex min-w-0 items-center gap-2 rounded-lg border border-border px-3 py-2"
          >
            <StatusDot tone={device.connected ? "green" : "amber"} />
            <span className="min-w-0 flex-1 truncate text-ui-base">
              {device.deviceName ||
                intl.formatMessage({ id: "settings.remoteControl.pairing.unknownDevice" })}
            </span>
            {kindBadge ? (
              <span className="shrink-0 rounded-md bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                {kindBadge}
              </span>
            ) : null}
            <span className="shrink-0 text-ui-xs text-foreground-subtle">
              {intl.formatMessage({
                id: device.connected
                  ? "settings.remoteControl.pairing.deviceConnected"
                  : "settings.remoteControl.pairing.deviceReconnecting",
              })}
            </span>
            {onDisconnectDevice ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-1.5 text-ui-xs text-foreground-subtle"
                disabled={disconnecting}
                data-testid={`remote-control-quick-disconnect-${device.deviceId}`}
                onClick={() => void onDisconnectDevice(device.deviceId)}
              >
                {disconnecting ? (
                  <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Unplug className="size-3.5" aria-hidden="true" />
                )}
                {intl.formatMessage({ id: "settings.remoteControl.devices.disconnect" })}
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
