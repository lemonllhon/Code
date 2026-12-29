import { createComputerUseRuntime } from "@lcode/lcode-cua";
import {
  callBrokerMethod,
  probeHelperHealth,
  type CuaWindowDiagnostics,
  type CuaWindowReadResult,
} from "@lcode/lcode-cua/broker";
import type { CuaHelperHandle, CuaHelperHost } from "@lcode/lcode-cua/broker/server";
import type { ServiceLogger } from "#src/foundation/logger/serviceLogger.js";
import { readMacCuaPermissionStatus } from "./macCuaPermissionStatus.js";
import { probeDesktopWindow } from "./cuaWindowRead.js";
import { startupReason } from "./windowsCuaHelperHostSupport.js";

interface DesktopDiagnosticRequest {
  transport: CuaHelperHandle;
  pid: number;
  workspacePath: string;
  workspaceIdentity?: string;
  probeWindowCapture?: boolean;
  isCurrent: () => boolean;
  hasMacPermissions?: () => Promise<boolean>;
}

export function helperStartFailure(error: unknown): CuaWindowReadResult {
  const reasonCode = startupReason(error);
  return { ok: false, reason: "helper-start-failed", ...(reasonCode ? { reasonCode } : {}) };
}

export async function hasMacDiagnosticPermissions(
  host: CuaHelperHost | undefined,
  isCurrent: () => boolean,
  logger: Pick<ServiceLogger, "info">,
): Promise<boolean> {
  if (!host) return false;
  const report = await readMacCuaPermissionStatus(host, isCurrent, logger);
  return (
    report.available !== false &&
    report.accessibility === "granted" &&
    report.screenRecording === "granted"
  );
}

export async function diagnoseDesktopWindow({
  transport,
  pid,
  workspacePath,
  workspaceIdentity,
  probeWindowCapture,
  isCurrent,
  hasMacPermissions,
}: DesktopDiagnosticRequest): Promise<CuaWindowReadResult> {
  const unavailable = { ok: false, reason: "unavailable" } as const;
  if (!isCurrent() || !transport.pid || !Number.isSafeInteger(pid) || pid < 1) return unavailable;
  const auth = { capability: transport.pluginAuthority, generation: transport.generation ?? 0 };
  const { socketPath } = transport;
  const health = await probeHelperHealth(socketPath, auth);
  if (!isCurrent() || health.pid !== transport.pid) return unavailable;
  const diagnostics: CuaWindowDiagnostics = {
    ...(health.helperVersion ? { helperVersion: health.helperVersion } : {}),
    ...(health.features ? { features: health.features } : {}),
  };
  // xa11y 在 macOS 上枚举前同时依赖辅助功能与窗口可见性。遵循已有授权面板，禁止检测隐式申请权限。
  if (hasMacPermissions) {
    const granted = await hasMacPermissions();
    if (!isCurrent()) return unavailable;
    if (!granted) return { ok: false, reason: "permission-required", diagnostics };
  }
  // 旧版 permission_status 不认识 probeInput，不能把默认响应误判成已验证输入。
  if (health.features?.includes("inputProbe")) {
    let report: unknown;
    try {
      report = await callBrokerMethod({
        socketPath,
        ...auth,
        method: "permission_status",
        params: { probeInput: true },
      });
    } catch (_inputProbeUnavailable) {
      // 传输故障时输入维持未验证，可继续做独立的窗口测试。
      void _inputProbeUnavailable;
    }
    if (report && typeof report === "object") {
      for (const name of ["keyboard", "pointer", "text"] as const) {
        const value = (report as Record<string, unknown>)[name];
        if (typeof value === "boolean") diagnostics[name] = value;
      }
    }
  }
  if (!isCurrent()) return unavailable;
  const runtime = createComputerUseRuntime({
    brokerSocketPath: socketPath,
    brokerCapability: auth.capability,
    brokerGeneration: auth.generation,
  });
  const result = await probeDesktopWindow(
    runtime,
    pid,
    workspacePath,
    workspaceIdentity,
    probeWindowCapture === true,
  );
  return isCurrent() ? { ...result, diagnostics } : unavailable;
}
