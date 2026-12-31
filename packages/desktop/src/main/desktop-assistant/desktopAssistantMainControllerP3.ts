import type {
  DesktopAssistantComponentLifecycle,
  DesktopAssistantComponentManageRequest,
  DesktopAssistantComponentManageResult,
  DesktopAssistantLatencyMetrics,
  DesktopAssistantPlacement,
  DesktopAssistantRuntimeSnapshot,
  DesktopAssistantWindowBounds,
} from "@lcode/shared";
import { createDesktopAssistantComponentManager } from "./desktopAssistantComponentManager.js";
import type {
  ComponentProbeOptions,
  ComponentProbeResult,
} from "./desktopAssistantComponentProbe.js";
import {
  clampAssistantBoundsToDisplays,
  validateCommittedAssistantBounds,
  type DesktopDisplayDescriptor,
} from "./desktopAssistantDisplayBounds.js";
import { resolveDesktopAssistantPlatformCapabilities } from "./desktopAssistantPlatformCapabilities.js";

/**
 * 桌面助手 P3 跨平台能力矩阵、受校验组件管理、多屏位置恢复与脱敏性能计数辅助模块。
 */
export function createDesktopAssistantP3Support(options: {
  platform: NodeJS.Platform;
  arch: string;
  env: NodeJS.ProcessEnv;
  managedInstallDir?: string;
  probeOptions?: ComponentProbeOptions;
  verifyHandshake?: (binaryPath: string) => Promise<boolean>;
  getDisplays?: () => readonly DesktopDisplayDescriptor[];
  now: () => number;
}) {
  const manager = options.managedInstallDir
    ? createDesktopAssistantComponentManager({
        installRoot: options.managedInstallDir,
        platform: options.platform,
        now: options.now,
        probeOptions: options.probeOptions,
        verifyHandshake: options.verifyHandshake,
      })
    : null;

  let cachedLifecycle: DesktopAssistantComponentLifecycle | undefined;
  let lastSavedBounds: DesktopAssistantWindowBounds | undefined;
  let lastPlacement: DesktopAssistantPlacement = "top";
  let boundsRecovered = false;
  let lastCuaCapabilities:
    | {
        cuaEnabled: boolean;
        helperCompatible: boolean;
        permissionsReady: boolean;
        pointerContextAvailable: boolean;
        reason?: string;
      }
    | undefined;
  const metrics: DesktopAssistantLatencyMetrics = {
    unknownOutcomeCount: 0,
    timeoutCount: 0,
  };

  async function refreshLifecycle(
    probe: ComponentProbeResult,
    isBusy: () => boolean,
  ): Promise<void> {
    if (manager) {
      const managed = await manager.syncBundledCache(probe, isBusy);
      // 当探测选中随包新版本（例如 0.2.0 覆盖旧受管缓存 0.1.0）时，面板展示必须以当前实际运行版本为准。
      const activeVersion =
        probe.status.state === "ready" && probe.status.version
          ? probe.status.version
          : managed.installedVersion;
      cachedLifecycle = {
        ...managed,
        installedVersion: activeVersion,
        ...(probe.binarySizeBytes !== undefined ? { binarySizeBytes: probe.binarySizeBytes } : {}),
      };
      return;
    }
    cachedLifecycle = {
      installedVersion: probe.status.version,
      previousVersion: null,
      rollbackAvailable: false,
      pendingUpgradeVersion: null,
      deferredWhileBusy: false,
      ...(probe.binarySizeBytes !== undefined ? { binarySizeBytes: probe.binarySizeBytes } : {}),
      lastAction: "check",
      lastActionAt: probe.status.checkedAt,
    };
  }

  function resolveLaunchBounds(
    placement: DesktopAssistantPlacement,
    savedBounds?: DesktopAssistantWindowBounds,
  ): { bounds?: DesktopAssistantWindowBounds; recovered: boolean } {
    lastPlacement = placement;
    if (savedBounds) lastSavedBounds = savedBounds;
    if (placement !== "floating" && !savedBounds) {
      boundsRecovered = false;
      return { recovered: false };
    }
    const displays = options.getDisplays?.() ?? [];
    if (displays.length === 0) {
      boundsRecovered = false;
      return { bounds: savedBounds, recovered: false };
    }
    const resolved = clampAssistantBoundsToDisplays(savedBounds, displays, { placement });
    lastSavedBounds = resolved.bounds;
    boundsRecovered = resolved.recovered;
    return { bounds: resolved.bounds, recovered: resolved.recovered };
  }

  function recoverVisibleBounds(
    reason: "display_removed" | "user_reset",
    runtime: {
      sendBoundsUpdated?: (
        x: number,
        y: number,
        reason: "display_removed" | "out_of_bounds" | "user_reset",
      ) => void;
      persistBounds?: (bounds: DesktopAssistantWindowBounds) => Promise<void>;
      recordDiagnostic: (code: string) => void;
      emitState: () => void;
    },
  ): void {
    const displays = options.getDisplays?.() ?? [];
    if (displays.length === 0) return;
    const resolved = clampAssistantBoundsToDisplays(
      reason === "user_reset" ? undefined : lastSavedBounds,
      displays,
      { placement: reason === "user_reset" ? "top" : lastPlacement },
    );
    lastSavedBounds = resolved.bounds;
    boundsRecovered = reason === "user_reset" || resolved.recovered;
    const effectiveReason =
      reason === "user_reset" ? "user_reset" : (resolved.reason ?? "out_of_bounds");
    runtime.sendBoundsUpdated?.(resolved.bounds.x, resolved.bounds.y, effectiveReason);
    void runtime.persistBounds?.(resolved.bounds).catch(() => undefined);
    runtime.recordDiagnostic(`bounds_${effectiveReason}`);
    runtime.emitState();
  }

  function validateBoundsCommit(raw: {
    x: number;
    y: number;
    width: number;
    height: number;
  }): DesktopAssistantWindowBounds {
    const displays = options.getDisplays?.() ?? [];
    const clamped =
      displays.length > 0
        ? validateCommittedAssistantBounds(raw, displays)
        : {
            x: Math.round(raw.x),
            y: Math.round(raw.y),
            width: Math.max(160, Math.min(1_600, Math.round(raw.width))),
            height: Math.max(32, Math.min(1_200, Math.round(raw.height))),
          };
    lastSavedBounds = clamped;
    boundsRecovered = false;
    return clamped;
  }

  async function manageComponent(
    request: DesktopAssistantComponentManageRequest,
    runtime: {
      isBusy: () => boolean;
      fallbackRepairSourcePath: string | null;
      recheck: () => Promise<void>;
      snapshot: () => DesktopAssistantRuntimeSnapshot;
      recordDiagnostic?: (entry: {
        timestamp: number;
        category: "component";
        code: string;
        version?: string;
      }) => void;
      emitState?: () => void;
    },
  ): Promise<DesktopAssistantComponentManageResult> {
    const finish = (
      res: DesktopAssistantComponentManageResult,
    ): DesktopAssistantComponentManageResult => {
      runtime.recordDiagnostic?.({
        timestamp: options.now(),
        category: "component",
        code: res.reasonCode ?? `component_${res.status}`,
        version: res.snapshot?.component.version ?? undefined,
      });
      runtime.emitState?.();
      return res;
    };
    if (!manager) {
      return finish({
        ok: false,
        status: "failed",
        reasonCode: "component_manager_unconfigured",
        errorMessage: "Managed component installation directory is not configured",
        snapshot: runtime.snapshot(),
      });
    }
    const outcome = await manager.manage(request, {
      isBusy: runtime.isBusy,
      fallbackRepairSourcePath: runtime.fallbackRepairSourcePath,
    });
    if (outcome.status === "applied" || outcome.status === "rolled_back") {
      await runtime.recheck();
    } else {
      // 失败和暂缓都不切换实际组件。仅更新安装记录，保留随包版本及体积。
      const component = runtime.snapshot().component;
      cachedLifecycle =
        component.state === "ready"
          ? {
              ...outcome.lifecycle,
              installedVersion: component.version,
              binarySizeBytes: cachedLifecycle?.binarySizeBytes,
            }
          : outcome.lifecycle;
    }
    return finish({
      ok: outcome.ok,
      status: outcome.status,
      ...(outcome.reasonCode ? { reasonCode: outcome.reasonCode } : {}),
      ...(outcome.errorMessage ? { errorMessage: outcome.errorMessage } : {}),
      snapshot: runtime.snapshot(),
    });
  }

  async function flushDeferredUpgradeIfIdle(
    isBusy: () => boolean,
    recheck: () => Promise<void>,
  ): Promise<boolean> {
    if (!manager) return false;
    const outcome = await manager.applyDeferredIfIdle(isBusy);
    if (!outcome) return false;
    await recheck();
    return true;
  }

  return {
    refreshLifecycle,
    resolveLaunchBounds,
    recoverVisibleBounds,
    validateBoundsCommit,
    manageComponent,
    flushDeferredUpgradeIfIdle,
    recordLaunchLatency(reused: boolean, durationMs: number): void {
      if (reused) metrics.warmLaunchMs = durationMs;
      else metrics.coldLaunchMs = durationMs;
    },
    recordUnknownOutcome(): void {
      metrics.unknownOutcomeCount += 1;
    },
    recordTimeout(): void {
      metrics.timeoutCount += 1;
    },
    setCuaCapabilities(caps?: typeof lastCuaCapabilities): void {
      lastCuaCapabilities = caps;
    },
    getPlatformCapabilities(params: {
      componentState: ComponentProbeResult["status"]["state"];
      shortcutsStatus?: {
        summonRegistered: boolean;
        voiceRegistered: boolean;
        takeoverRegistered: boolean;
      };
    }) {
      return resolveDesktopAssistantPlatformCapabilities({
        platform: options.platform,
        arch: options.arch,
        env: options.env,
        componentState: params.componentState,
        cuaCapabilities: lastCuaCapabilities,
        shortcutsStatus: params.shortcutsStatus,
      });
    },
    getLifecycle: () => cachedLifecycle,
    getMetrics: (): DesktopAssistantLatencyMetrics => ({ ...metrics }),
    getBoundsRecovered: () => boundsRecovered,
  };
}
