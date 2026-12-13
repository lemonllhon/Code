import { usePrivacyProtection } from "@/shared/hooks/usePrivacyProtection.js";
import { Switch } from "@/components/ui/switch.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";
export function ProviderPrivacyControl() {
  const m = useProviderManagementCopy(),
    privacy = usePrivacyProtection();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="global-privacy-control">
      <ControlHintTooltip standalone title={m("globalPrivacyHelp")}>
        <span className="inline-flex items-center gap-2">
          <span className="text-ui-sm font-medium text-foreground">{m("privacyProtection")}</span>
          <Switch
            aria-label={m("privacyProtection")}
            checked={privacy.enabled}
            disabled={!privacy.loaded || privacy.busy}
            onCheckedChange={(value) => void privacy.setEnabled(value)}
          />
        </span>
      </ControlHintTooltip>
      {privacy.error ? (
        <span role="alert" className="text-ui-xs text-destructive">
          {m("error")}
        </span>
      ) : null}
    </div>
  );
}
