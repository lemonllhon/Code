import { isScreenCaptureProbeSuccess, type CuaHelperHost } from "@lcode/lcode-cua/broker/server";
import { shouldRunCuaScreenCaptureProbe } from "@lcode/lcode-cua/broker/ports";
import type {
  CuaPermissionStatusQueryOptions,
  CuaPermissionStatusResult,
} from "./cuaPermissionService.js";
import type { ServiceLogger } from "../logger/serviceLogger.js";

type PermissionHost = Pick<
  CuaHelperHost,
  | "generation"
  | "queryPermissionStatus"
  | "queryScreenCaptureProbe"
  | "queryScreenRecordingPreflight"
>;
type ScreenGrant = Awaited<ReturnType<CuaHelperHost["queryPermissionStatus"]>>["screen_recording"];

export async function runCuaScreenCaptureReadinessProbe(
  host: Pick<PermissionHost, "queryScreenCaptureProbe">,
  screenRecording: ScreenGrant,
  queryOptions?: CuaPermissionStatusQueryOptions,
): Promise<boolean> {
  if (!shouldRunCuaScreenCaptureProbe(screenRecording, queryOptions)) return false;
  try {
    return isScreenCaptureProbeSuccess(await host.queryScreenCaptureProbe());
  } catch {
    return false;
  }
}

async function readFreshScreenGrant(
  host: Pick<PermissionHost, "queryScreenRecordingPreflight">,
  resident: ScreenGrant,
) {
  let fresh: ScreenGrant | undefined;
  try {
    fresh = await host.queryScreenRecordingPreflight();
  } catch {
    // 新进程启动失败时保留常驻进程的独立授权读数，并在诊断中保留缺失样本。
  }
  return { fresh, effective: fresh === "granted" || fresh === "denied" ? fresh : resident };
}

export async function resolveCuaScreenRecordingState(
  host: Pick<PermissionHost, "queryScreenRecordingPreflight">,
  reported: ScreenGrant,
): Promise<ScreenGrant> {
  return (await readFreshScreenGrant(host, reported)).effective;
}

export async function readMacCuaPermissionStatus(
  host: PermissionHost,
  isCurrent: () => boolean,
  logger: Pick<ServiceLogger, "info">,
  options?: CuaPermissionStatusQueryOptions,
): Promise<CuaPermissionStatusResult> {
  const unavailable = {
    available: false,
    reason: "LCode Computer Use lifecycle is disposed.",
  } as const;
  const report = await host.queryPermissionStatus();
  if (!isCurrent()) return unavailable;
  // 常驻 Helper 可能仍持有撤销前的录屏授权；新进程预检不可用时沿用当前报告。
  const { fresh: freshScreenRecording, effective: screenRecording } = await readFreshScreenGrant(
    host,
    report.screen_recording,
  );
  if (!isCurrent()) return unavailable;
  const screenCaptureProbeOk = await runCuaScreenCaptureReadinessProbe(
    host,
    screenRecording,
    options,
  );
  if (!isCurrent()) return unavailable;

  const accessibilityProbeOk =
    report.accessibility_probe?.ok === true &&
    report.accessibility_probe.classification === "functional";
  // 单独记录授权与能力测试，避免仅有 getStatus OK 时无法区分系统拒绝、探针失败和未执行。
  logger.info(undefined, "Computer Use permission status", {
    generation: host.generation ?? null,
    accessibility: report.accessibility,
    accessibilityProbeOk,
    residentScreenRecording: report.screen_recording,
    freshScreenRecording: freshScreenRecording ?? null,
    screenRecording,
    screenCaptureProbeOk: shouldRunCuaScreenCaptureProbe(screenRecording, options)
      ? screenCaptureProbeOk
      : null,
  });
  return {
    grantOwner: report.grant_owner,
    grantOwnerDisplayName:
      typeof report.owner?.display_name === "string"
        ? report.owner.display_name
        : report.grant_owner,
    accessibility: report.accessibility,
    accessibilityProbeOk,
    screenRecording,
    screenCaptureProbeOk,
  };
}
