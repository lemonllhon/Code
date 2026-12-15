// 每个接入请求只持有自己的按钮等待态与命名草稿；授权事实由 Main 投影提供。
import { useState } from "react";
import { LoaderCircle } from "lucide-react";
import { REMOTE_CONTROL_DEVICE_NAME_MAX_LENGTH } from "@lcode/shared";
import type { RemotePairingPendingDevice } from "./remoteControlBridge.js";
import { formatRemoteClientKindLabel } from "./remoteControlClientKindLabel.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";

export function RemotePairingDeviceRequest({
  pendingDevice,
  busy,
  onDecide,
}: {
  pendingDevice: RemotePairingPendingDevice;
  busy: boolean;
  onDecide: (requestId: string, accept: boolean, deviceName?: string) => Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  const [decidePending, setDecidePending] = useState(false);
  const [nameDraft, setNameDraft] = useState(() => pendingDevice.deviceName?.trim() ?? "");
  const clientKindLabel = formatRemoteClientKindLabel(pendingDevice.clientKind, intl);

  async function handleDecide(accept: boolean) {
    setDecidePending(true);
    try {
      await onDecide(
        pendingDevice.requestId,
        accept,
        accept ? nameDraft.trim() || undefined : undefined,
      );
    } finally {
      setDecidePending(false);
    }
  }
  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface px-4 py-3"
      data-testid="remote-control-pairing-device-request"
    >
      <div className="min-w-0">
        <div className="mb-1 flex flex-wrap items-center gap-2">
          <p className="text-ui-xs text-foreground-subtle">
            {intl.formatMessage({ id: "settings.remoteControl.pairing.status.pairing" })}
          </p>
          {clientKindLabel ? (
            <span className="rounded-md border border-border bg-card px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
              {clientKindLabel}
            </span>
          ) : null}
        </div>
        <div className="text-ui-base font-medium text-foreground">
          {pendingDevice.deviceName?.trim() ||
            intl.formatMessage({ id: "settings.remoteControl.pairing.unknownDevice" })}
        </div>
        {pendingDevice.ua ? (
          <div className="mt-1 truncate text-ui-xs font-mono text-foreground-subtle">
            {pendingDevice.ua}
          </div>
        ) : null}
      </div>
      <div className="flex flex-col gap-1">
        <label className="text-ui-xs text-foreground-subtle">
          {intl.formatMessage({ id: "settings.remoteControl.pairing.nameLabel" })}
        </label>
        <Input
          size="sm"
          maxLength={REMOTE_CONTROL_DEVICE_NAME_MAX_LENGTH}
          value={nameDraft}
          disabled={busy || decidePending}
          placeholder={intl.formatMessage({ id: "settings.remoteControl.pairing.namePlaceholder" })}
          data-testid={`remote-control-pairing-name-${pendingDevice.requestId}`}
          onChange={(event) => setNameDraft(event.currentTarget.value)}
        />
      </div>
      <p className="text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: "settings.remoteControl.pairing.deviceRequestDescription" })}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="lg"
          disabled={busy || decidePending}
          onClick={() => void handleDecide(true)}
        >
          {decidePending ? (
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          ) : null}
          {intl.formatMessage({ id: "settings.remoteControl.pairing.allow" })}
        </Button>
        <Button
          type="button"
          size="lg"
          variant="outline"
          disabled={busy || decidePending}
          onClick={() => void handleDecide(false)}
        >
          {intl.formatMessage({ id: "settings.remoteControl.pairing.reject" })}
        </Button>
      </div>
    </div>
  );
}
