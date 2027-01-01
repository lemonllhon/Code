import { createComputerUseRuntime } from "@lcode/lcode-cua";
import { isRemoteWorkspaceIdentity } from "@lcode/shared";
import type { ICuaPermissionService } from "@lcode/lcode-cua/broker";
import {
  callBrokerMethod,
  probeHelperHealth,
  type CuaAssistantCapabilities,
  type CuaConfirmedTargetReadResult,
  type CuaTargetWindowListResult,
  type CuaWindowDiagnostics,
  type CuaWindowReadResult,
} from "@lcode/lcode-cua/broker";
import type { CuaHelperHandle, CuaHelperHost } from "@lcode/lcode-cua/broker/server";
import type { ServiceLogger } from "#src/foundation/logger/serviceLogger.js";
import { readMacCuaPermissionStatus } from "./macCuaPermissionStatus.js";
import { probeDesktopWindow } from "./cuaWindowRead.js";
import {
  listTargetWindowsWithRuntime,
  readConfirmedTargetScopeWithRuntime,
} from "./cuaTargetPreview.js";
import { runInputDiagnostic, type InputRequest } from "./cuaInputTestBridge.js";
import { startupReason } from "./windowsCuaHelperHostSupport.js";

interface DesktopDiagnosticRequest {
  transport: CuaHelperHandle;
  pid: number;
  workspacePath: string;
  workspaceIdentity?: string;
  probeWindowCapture?: boolean;
  inputTest?: InputRequest;
  isCurrent: () => boolean;
  hasMacPermissions?: () => Promise<boolean>;
}

type Scope = Pick<DesktopDiagnosticRequest, "workspacePath" | "workspaceIdentity">;
export function createWindowDiagnostics(options: {
  local: boolean;
  port?: InputRequest["port"] | null;
  paste?: InputRequest["paste"];
  prepare(
    scope: Scope,
  ): Promise<
    Pick<DesktopDiagnosticRequest, "transport" | "isCurrent" | "hasMacPermissions"> | undefined
  >;
}) {
  let active: { key: string; runId: string; controller: AbortController } | undefined;
  let disposed = false;
  const unavailable = { ok: false, reason: "unavailable" } as const;
  async function diagnose(scope: Scope, probeWindowCapture: boolean, inputTest?: InputRequest) {
    const pid = Number(process.env.LCODE_CUA_LAUNCHER_PID);
    if (
      disposed ||
      !options.local ||
      !["win32", "linux", "darwin"].includes(process.platform) ||
      typeof scope.workspacePath !== "string" ||
      !scope.workspacePath.trim() ||
      (scope.workspaceIdentity != null && typeof scope.workspaceIdentity !== "string") ||
      !Number.isSafeInteger(pid) ||
      pid <= 0 ||
      isRemoteWorkspaceIdentity(scope.workspaceIdentity?.trim() || scope.workspacePath)
    )
      return unavailable;
    try {
      const prepared = await options.prepare(scope);
      if (!prepared) return unavailable;
      const isCurrent = () =>
        !disposed && !inputTest?.controller.signal.aborted && prepared.isCurrent();
      const result = await diagnoseDesktopWindow({
        ...prepared,
        ...scope,
        pid,
        isCurrent,
        probeWindowCapture,
        inputTest,
      });
      if (inputTest && !isCurrent() && (result.ok || result.reason !== "release-unconfirmed"))
        return { ok: false, reason: "input-cancelled" } as const;
      return result;
    } catch (error) {
      return helperStartFailure(error);
    }
  }
  async function prepareLocalHelperContext(scope: Scope) {
    if (
      disposed ||
      !options.local ||
      !["win32", "linux", "darwin"].includes(process.platform) ||
      typeof scope.workspacePath !== "string" ||
      !scope.workspacePath.trim() ||
      (scope.workspaceIdentity != null && typeof scope.workspaceIdentity !== "string") ||
      isRemoteWorkspaceIdentity(scope.workspaceIdentity?.trim() || scope.workspacePath)
    ) {
      return undefined;
    }
    const prepared = await options.prepare(scope);
    if (!prepared || disposed || !prepared.isCurrent()) return undefined;
    const { transport } = prepared;
    const auth = { capability: transport.pluginAuthority, generation: transport.generation ?? 0 };
    const health = await probeHelperHealth(transport.socketPath, auth);
    if (disposed || !prepared.isCurrent() || health.pid !== transport.pid) return undefined;
    const permissionsReady = prepared.hasMacPermissions ? await prepared.hasMacPermissions() : true;
    const features = health.features ?? [];
    const helperCompatible = features.includes("safeInput") && features.includes("interrupt");
    const pointerContextAvailable = features.includes("pointerContext");
    const createRuntime = () =>
      createComputerUseRuntime({
        brokerSocketPath: transport.socketPath,
        brokerCapability: auth.capability,
        brokerGeneration: auth.generation,
      });
    return {
      health,
      permissionsReady,
      helperCompatible,
      pointerContextAvailable,
      createRuntime,
    };
  }

  const service: Pick<
    ICuaPermissionService,
    | "testWindowRead"
    | "testInput"
    | "cancelInputTest"
    | "probeAssistantCapabilities"
    | "listTargetWindows"
    | "readConfirmedTargetScope"
  > = {
    async probeAssistantCapabilities(
      workspacePath,
      workspaceIdentity,
    ): Promise<CuaAssistantCapabilities> {
      try {
        const ctx = await prepareLocalHelperContext({ workspacePath, workspaceIdentity });
        if (!ctx) {
          return {
            cuaEnabled: false,
            helperCompatible: false,
            permissionsReady: false,
            pointerContextAvailable: false,
            reason: "unavailable",
          };
        }
        return {
          cuaEnabled: true,
          helperCompatible: ctx.helperCompatible,
          permissionsReady: ctx.permissionsReady,
          pointerContextAvailable: ctx.pointerContextAvailable,
          ...(ctx.health.helperVersion ? { helperVersion: ctx.health.helperVersion } : {}),
        };
      } catch (_probeErr) {
        // 能力探测失败 fail-closed，绝不开放 look/act。
        void _probeErr;
        return {
          cuaEnabled: false,
          helperCompatible: false,
          permissionsReady: false,
          pointerContextAvailable: false,
          reason: "helper_probe_failed",
        };
      }
    },
    async listTargetWindows(
      workspacePath,
      workspaceIdentity,
      query,
    ): Promise<CuaTargetWindowListResult> {
      try {
        const backgroundBrowserOnly = query?.backgroundBrowserOnly === true;
        if (backgroundBrowserOnly && query?.foregroundOnly !== false) return unavailable;
        const ctx = await prepareLocalHelperContext({ workspacePath, workspaceIdentity });
        if (!ctx) return { ok: false, reason: "unavailable" };
        if (!ctx.permissionsReady) return { ok: false, reason: "permission-required" };
        if (!ctx.helperCompatible) return { ok: false, reason: "helper-incompatible" };
        return await listTargetWindowsWithRuntime(ctx.createRuntime(), {
          workspacePath,
          workspaceIdentity,
          pointerContextAvailable: ctx.pointerContextAvailable,
          foregroundOnly: query?.foregroundOnly === true,
          backgroundBrowserOnly,
        });
      } catch (_listErr) {
        void _listErr;
        return { ok: false, reason: "window-list-failed" };
      }
    },
    async readConfirmedTargetScope(
      workspacePath,
      workspaceIdentity,
      target,
    ): Promise<CuaConfirmedTargetReadResult> {
      try {
        const ctx = await prepareLocalHelperContext({ workspacePath, workspaceIdentity });
        if (!ctx) return { ok: false, reason: "unavailable" };
        if (!ctx.permissionsReady) return { ok: false, reason: "permission_required" };
        if (target.scope === "pointer" && !ctx.pointerContextAvailable) {
          return { ok: false, reason: "pointer_unavailable" };
        }
        return await readConfirmedTargetScopeWithRuntime(ctx.createRuntime(), {
          workspacePath,
          workspaceIdentity,
          pid: target.pid,
          windowId: target.windowId,
          scope: target.scope,
        });
      } catch (_readErr) {
        void _readErr;
        return { ok: false, reason: "window_changed" };
      }
    },
    async testWindowRead(workspacePath, workspaceIdentity, options) {
      return diagnose({ workspacePath, workspaceIdentity }, options?.probeWindowCapture === true);
    },
    async testInput(workspacePath, workspaceIdentity, runId, locale) {
      if (
        !options.port ||
        active ||
        typeof runId !== "string" ||
        !runId ||
        runId.length > 80 ||
        (locale !== "zh-CN" && locale !== "en-US") ||
        (workspaceIdentity != null && typeof workspaceIdentity !== "string")
      )
        return unavailable;
      const controller = new AbortController();
      active = { key: workspaceIdentity?.trim() || workspacePath, runId, controller };
      try {
        return await diagnose({ workspacePath, workspaceIdentity }, false, {
          port: options.port,
          controller,
          locale,
          paste: options.paste,
        });
      } finally {
        active = undefined;
      }
    },
    async cancelInputTest(workspacePath, workspaceIdentity, runId) {
      if (
        active &&
        active.runId === runId &&
        (workspaceIdentity == null || typeof workspaceIdentity === "string") &&
        active.key === (workspaceIdentity?.trim() || workspacePath)
      )
        active.controller.abort();
    },
  };
  return {
    service,
    dispose() {
      disposed = true;
      active?.controller.abort();
    },
  };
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
  inputTest,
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
  const createRuntime = () =>
    createComputerUseRuntime({
      brokerSocketPath: socketPath,
      brokerCapability: auth.capability,
      brokerGeneration: auth.generation,
    });
  if (inputTest) {
    // 旧版会在窗口切换后主动抢焦，不能以版本字符串或初始化成功代替真实的安全能力。
    if (!health.features?.includes("safeInput") || !health.features.includes("interrupt")) {
      return { ok: false, reason: "input-unsupported", diagnostics };
    }
    if (
      diagnostics.pointer === false ||
      diagnostics.text === false ||
      diagnostics.keyboard === false
    )
      return { ok: false, reason: "input-failed", diagnostics };
    const result = await runInputDiagnostic(
      {
        ...inputTest,
        paste:
          health.features.includes("richPaste") && health.features.includes("pasteTarget")
            ? inputTest.paste
            : undefined,
      },
      { pid, workspacePath, workspaceIdentity, isCurrent },
      createRuntime,
    );
    return { ...result, diagnostics };
  }
  const result = await probeDesktopWindow(
    createRuntime(),
    pid,
    workspacePath,
    workspaceIdentity,
    probeWindowCapture === true,
  );
  return isCurrent() ? { ...result, diagnostics } : unavailable;
}
