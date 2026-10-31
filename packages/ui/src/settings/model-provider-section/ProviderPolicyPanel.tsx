import { useState } from "react";
import { resolveProviderExecutionPolicy } from "@lcode/shared";
import { useSettings } from "@/hooks/useSettingService.js";
import { Button } from "@/components/ui/button.js";
import { Card, CardContent } from "@/components/ui/card.js";
import { ProviderGlobalPolicyDialog } from "./ProviderGlobalPolicyDialog.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";

export function ProviderPolicyPanel() {
  const { settings } = useSettings();
  const m = useProviderManagementCopy();
  const [open, setOpen] = useState(false);
  if (!settings)
    return (
      <p role="status" className="text-ui-caption text-foreground-subtle">
        {m("loading")}
      </p>
    );
  const policy = resolveProviderExecutionPolicy(settings.providerExecutionPolicy);
  return (
    <div className="space-y-3">
      <p className="text-ui-caption text-foreground-subtle">{m("globalHelp")}</p>
      <div className="grid gap-3 @min-[38rem]:grid-cols-2">
        <Card size="sm">
          <CardContent className="space-y-2">
            <h3 className="text-ui-base font-medium">{m("context")}</h3>
            <p className="text-ui-caption">
              {policy.context.enabled ? m(policy.context.mode) : m("disabled")}
              {policy.context.mode === "custom"
                ? ` · ${policy.context.targetTokens.toLocaleString()} Token`
                : null}
            </p>
          </CardContent>
        </Card>
        <Card size="sm">
          <CardContent className="space-y-2">
            <h3 className="text-ui-base font-medium">{m("privacy")}</h3>
            <p className="text-ui-caption">
              {settings.privacyProtectionEnabled ? m("protectionOn") : m("protectionOff")}
            </p>
          </CardContent>
        </Card>
      </div>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        {m("defaults")}
      </Button>
      {open ? <ProviderGlobalPolicyDialog open={open} onOpenChange={setOpen} /> : null}
    </div>
  );
}
