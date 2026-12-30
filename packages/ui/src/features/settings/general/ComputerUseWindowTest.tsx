import { useEffect, useRef, useState } from "react";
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
  "input-unsupported": "settings.computerUse.windowTest.oldHelper",
  "input-cancelled": "settings.computerUse.windowTest.cancelled",
  "input-failed": "settings.computerUse.windowTest.verifyFailed",
  "release-unconfirmed": "settings.computerUse.windowTest.releaseUnknown",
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
  const inputStatus = (
    key: "pointer" | "text" | "keyboard" | "interrupt" | "richPaste",
    fallback: string,
  ) => {
    const state = result.input?.[key];
    return state ? message(state === "passed" ? "verified" : state) : fallback;
  };
  const initialized = (value?: boolean) =>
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
    ["keyboard", inputStatus("keyboard", initialized(report.keyboard))],
    ["pointer", inputStatus("pointer", initialized(report.pointer))],
    ["text", inputStatus("text", initialized(report.text))],
    ["interrupt", inputStatus("interrupt", support("interrupt"))],
    ["preview", support("windowPreview")],
    ["richPaste", inputStatus("richPaste", support("richPaste"))],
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
      <p className="text-foreground-subtle">{message(result.input ? "verifiedNote" : "note")}</p>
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
  const { intl, locale } = useLCodeIntl();
  const { cuaPermissionService } = useServices();
  const inFlight = useRef<{ cancel?: () => void } | null>(null);
  useEffect(
    () => () => {
      inFlight.current?.cancel?.();
      inFlight.current = null;
    },
    [],
  );
  const [result, setResult] = useState<TestResult | "checking" | "testing" | null>(null);
  const checking = result === "checking" || result === "testing";
  const messageId = !result
    ? "settings.computerUse.windowTest.initial"
    : result === "checking"
      ? "settings.computerUse.windowTest.checking"
      : result === "testing"
        ? "settings.computerUse.windowTest.testing"
        : result.ok
          ? result.input
            ? "settings.computerUse.windowTest.successInput"
            : "settings.computerUse.windowTest.success"
          : (failureMessages[result.reasonCode ?? result.reason] ??
            "settings.computerUse.windowTest.unavailable");

  async function testWindow(probeWindowCapture: boolean, live = false) {
    if (inFlight.current) return;
    const runId = live ? crypto.getRandomValues(new Uint32Array(4)).join("-") : "";
    const request = {
      cancel: live
        ? () => {
            void cuaPermissionService
              ?.cancelInputTest(workspacePath, workspaceIdentity, runId)
              .catch(() => {});
          }
        : undefined,
    };
    inFlight.current = request;
    setResult(live ? "testing" : "checking");
    try {
      const next = live
        ? await cuaPermissionService?.testInput(
            workspacePath,
            workspaceIdentity,
            runId,
            locale?.startsWith("zh") ? "zh-CN" : "en-US",
          )
        : await cuaPermissionService?.testWindowRead(workspacePath, workspaceIdentity, {
            probeWindowCapture,
          });
      if (inFlight.current === request) setResult(next ?? { ok: false, reason: "unavailable" });
    } catch {
      if (inFlight.current === request) setResult({ ok: false, reason: "unavailable" });
    } finally {
      if (inFlight.current === request) inFlight.current = null;
    }
  }
  return (
    <SettingsRow
      label={intl.formatMessage({ id: "settings.computerUse.windowTest.label" })}
      description={intl.formatMessage({ id: "settings.computerUse.windowTest.privacy" })}
      detail={
        <div role="status" className="space-y-2 text-ui-sm" aria-atomic="true">
          <p>{intl.formatMessage({ id: messageId })}</p>
          {result && typeof result !== "string" && <DiagnosticResults result={result} />}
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
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={result === "checking"}
            className="max-w-full whitespace-normal"
            onClick={() =>
              result === "testing" ? inFlight.current?.cancel?.() : void testWindow(false, true)
            }
          >
            {intl.formatMessage({
              id:
                result === "testing"
                  ? "settings.computerUse.windowTest.stop"
                  : "settings.computerUse.windowTest.verifyButton",
            })}
          </Button>
        </div>
      }
    />
  );
}
