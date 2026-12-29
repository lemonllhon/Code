import { useRef, useState } from "react";
import type { ICuaPermissionService } from "@lcode/services";
import { Button } from "@/components/ui/button.js";
import { useServices } from "@/shared/hooks/useServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";

const failureMessages: Record<string, string> = {
  "helper-start-failed": "settings.computerUse.windowTest.helperFailed",
  "window-not-found": "settings.computerUse.windowTest.windowMissing",
  "window-read-failed": "settings.computerUse.windowTest.readFailed",
  "permission-required": "settings.computerUse.windowTest.permission",
  NO_DISPLAY: "settings.computerUse.windowTest.noDisplay",
  X11_DISPLAY_REQUIRED: "settings.computerUse.windowTest.x11",
  INVALID_BACKEND: "settings.computerUse.windowTest.backend",
  UINPUT_DENIED: "settings.computerUse.windowTest.uinput",
  ATSPI_UNAVAILABLE: "settings.computerUse.windowTest.atspi",
  INPUT_UNAVAILABLE: "settings.computerUse.windowTest.inputFailed",
  NATIVE_UNAVAILABLE: "settings.computerUse.windowTest.nativeFailed",
};

type TestResult = Awaited<ReturnType<ICuaPermissionService["testWindowRead"]>>;

function DiagnosticResults({ result }: { result: TestResult }) {
  const { intl } = useLCodeIntl();
  const report = result.diagnostics;
  if (!report) return null;
  const message = (key: string) =>
    intl.formatMessage({ id: "settings.computerUse.windowTest." + key });
  const inputStatus = (value?: boolean) =>
    message(value === true ? "initialized" : value === false ? "notReady" : "untested");
  const support = (capability: string) =>
    message(
      !report.features
        ? "undeclared"
        : report.features.includes(capability)
          ? "supported"
          : "unsupported",
    );
  const items = [
    ["helper", report.helperVersion ?? message("legacy")],
    ["screenshot", message(result.capture ?? "untested")],
    ["keyboard", inputStatus(report.keyboard)],
    ["pointer", inputStatus(report.pointer)],
    ["text", inputStatus(report.text)],
    ["interrupt", support("interrupt")],
    ["preview", support("windowPreview")],
    ["richPaste", support("richPaste")],
  ] as const;
  return (
    <div className="space-y-2 text-ui-sm">
      <dl className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
        {items.map(([key, value]) => (
          <div key={key} className="flex flex-wrap justify-between gap-x-3">
            <dt className="text-foreground-subtle">{message(key)}</dt>
            <dd className="text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-foreground-subtle">{message("note")}</p>
    </div>
  );
}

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
  const [result, setResult] = useState<TestResult | "checking" | null>(null);
  const checking = result === "checking";
  const messageId = !result
    ? "settings.computerUse.windowTest.initial"
    : result === "checking"
      ? "settings.computerUse.windowTest.checking"
      : result.ok
        ? "settings.computerUse.windowTest.success"
        : (failureMessages[result.reasonCode ?? result.reason] ??
          "settings.computerUse.windowTest.unavailable");

  async function testWindow(probeWindowCapture: boolean) {
    if (inFlight.current) return;
    inFlight.current = true;
    setResult("checking");
    try {
      const next = await cuaPermissionService?.testWindowRead(workspacePath, workspaceIdentity, {
        probeWindowCapture,
      });
      setResult(next ?? { ok: false, reason: "unavailable" });
    } catch {
      setResult({ ok: false, reason: "unavailable" });
    } finally {
      inFlight.current = false;
    }
  }
  return (
    <SettingsRow
      label={intl.formatMessage({ id: "settings.computerUse.windowTest.label" })}
      description={intl.formatMessage({ id: "settings.computerUse.windowTest.privacy" })}
      detail={
        <div role="status" className="space-y-2 text-ui-sm" aria-atomic="true">
          <p>{intl.formatMessage({ id: messageId })}</p>
          {result && result !== "checking" && <DiagnosticResults result={result} />}
        </div>
      }
      control={
        <div className="flex min-w-0 flex-wrap gap-2 md:justify-end">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={checking}
            onClick={() => void testWindow(false)}
          >
            {intl.formatMessage({ id: "settings.computerUse.windowTest.button" })}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={checking}
            onClick={() => void testWindow(true)}
          >
            {intl.formatMessage({ id: "settings.computerUse.windowTest.captureButton" })}
          </Button>
        </div>
      }
    />
  );
}
