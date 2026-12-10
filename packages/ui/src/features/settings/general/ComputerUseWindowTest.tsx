import { useRef, useState } from "react";
import { Button } from "@/components/ui/button.js";
import { useServices } from "@/shared/hooks/useServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";

const failureMessages: Record<string, string> = {
  "helper-start-failed": "settings.computerUse.windowTest.helperFailed",
  "window-not-found": "settings.computerUse.windowTest.windowMissing",
  "window-read-failed": "settings.computerUse.windowTest.readFailed",
};

export function ComputerUseWindowTest({
  workspacePath,
  workspaceIdentity,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
}) {
  const { intl } = useLCodeIntl();
  const { cuaPermissionService } = useServices();
  const inFlight = useRef(false);
  const [messageId, setMessageId] = useState("settings.computerUse.windowTest.initial");
  const checking = messageId === "settings.computerUse.windowTest.checking";

  async function testWindow() {
    if (inFlight.current) return;
    inFlight.current = true;
    setMessageId("settings.computerUse.windowTest.checking");
    try {
      const result = await cuaPermissionService?.testWindowRead(workspacePath, workspaceIdentity);
      setMessageId(
        result?.ok
          ? "settings.computerUse.windowTest.success"
          : (failureMessages[result?.reason ?? "unavailable"] ??
              "settings.computerUse.windowTest.unavailable"),
      );
    } catch {
      setMessageId("settings.computerUse.windowTest.unavailable");
    } finally {
      inFlight.current = false;
    }
  }
  return (
    <SettingsRow
      label={intl.formatMessage({ id: "settings.computerUse.windowTest.label" })}
      description={<span role="status">{intl.formatMessage({ id: messageId })}</span>}
      control={
        <Button type="button" variant="outline" size="sm" disabled={checking} onClick={testWindow}>
          {intl.formatMessage({ id: "settings.computerUse.windowTest.button" })}
        </Button>
      }
    />
  );
}
