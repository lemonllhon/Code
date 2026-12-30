import { basename } from "node:path";
import {
  PlatformChannels,
  type DesktopAssistantComponentStatus,
  type DesktopAssistantOpenRequest,
  type DesktopAssistantOpenResult,
  type DesktopAssistantRuntimeSnapshot,
  type DesktopAssistantWindowContext,
  type HostCuaOperationStateResponse,
} from "@lcode/shared";
import type { CuaTakeoverState } from "@lcode/shared/lcode-protocol-v4";
import { probeDesktopAssistantComponent } from "./desktopAssistantComponentProbe.js";
import { createDesktopAssistantCoordinator } from "./desktopAssistantCoordinator.js";
import { createDesktopAssistantHostBridge } from "./desktopAssistantHostBridge.js";
import { createLocalAudioCaptureLease } from "./localAudioCaptureLease.js";
import {
  applyCuaOperationStateUpdate,
  createAssistantBridgeCallbacks,
  dispatchGlobalAssistantShortcutAction,
  pushAssistantConfigSummary,
  resolveOpenBindingInputs,
} from "./desktopAssistantMainControllerActions.js";
import {
  buildAssistantWindowExtraArgs,
  buildDesktopAssistantSnapshot,
  createDiagnosticRingBuffer,
  createInitialComponentProbe,
  createWindowAudioLeaseTracker,
  isLocalDesktopWorkspaceContext,
  mergeDesktopAssistantWindowContext,
  type DesktopAssistantHostBridgeLike,
  type DesktopAssistantMainControllerOptions,
} from "./desktopAssistantMainControllerHelpers.js";

export type {
  DesktopAssistantHostBridgeLike,
  DesktopAssistantMainControllerOptions,
} from "./desktopAssistantMainControllerHelpers.js";

/**
 * Desktop Main 侧桌面助手总控：
 * 管理组件自检、单实例协调器、原窗口 Local Host 桥接、全应用采音互斥租约与脱敏诊断记录。
 */
export function createDesktopAssistantMainController(
  options: DesktopAssistantMainControllerOptions,
) {
  const now = options.now ?? (() => Date.now());
  const platform = options.platform ?? process.platform;
  const runProbe = options.probeComponent ?? probeDesktopAssistantComponent;
  const buildBridge = options.createHostBridge ?? createDesktopAssistantHostBridge;
  const captureLease = createLocalAudioCaptureLease();
  const windowContexts = new Map<number, DesktopAssistantWindowContext>();
  const diagnostics = createDiagnosticRingBuffer(32);

  let cachedProbe = createInitialComponentProbe();
  let activeBridge: DesktopAssistantHostBridgeLike | null = null;
  let activeCoordinator: ReturnType<typeof createDesktopAssistantCoordinator> | null = null;
  let activeBinaryPath: string | null = null;
  let activeOwnerWindowId: number | null = null;
  let activeWorkspaceDisplayName: string | undefined;
  let activeSessionDisplayName: string | undefined;
  let activeCuaTurnId: string | null = null;
  let activeTakeoverState: CuaTakeoverState["state"] | null = null;
  let pendingApprovalInteractionId: string | null = null;
  let shortcutsStatus:
    | { summonRegistered: boolean; voiceRegistered: boolean; takeoverRegistered: boolean }
    | undefined;
  let lastLocalWindowId: number | null = null;
  let status: DesktopAssistantRuntimeSnapshot["status"] = "stopped";
  let configRevision = 0;

  function buildSnapshot(): DesktopAssistantRuntimeSnapshot {
    return buildDesktopAssistantSnapshot({
      status,
      pid: activeCoordinator?.getActiveAssistantPid() ?? null,
      binding: activeCoordinator?.getActiveBinding() ?? null,
      workspaceDisplayName: activeWorkspaceDisplayName,
      sessionDisplayName: activeSessionDisplayName,
      activeCuaTurnId,
      takeoverState: activeTakeoverState,
      pendingApprovalInteractionId,
      shortcutsStatus,
      captureLease,
      probe: cachedProbe,
      diagnostics: diagnostics.list(),
    });
  }

  function emitState(): void {
    options.broadcastState(PlatformChannels.DesktopAssistantState, buildSnapshot());
  }

  const windowLeases = createWindowAudioLeaseTracker(captureLease, emitState);

  async function checkComponent(): Promise<DesktopAssistantComponentStatus> {
    cachedProbe = await runProbe(options.probeOptions);
    diagnostics.record(cachedProbe.diagnostic);
    emitState();
    return cachedProbe.status;
  }

  async function pushConfigSummaryToAssistant(): Promise<void> {
    if (!activeBridge || !activeCoordinator || activeOwnerWindowId === null) return;
    try {
      configRevision += 1;
      await pushAssistantConfigSummary({
        bridge: activeBridge,
        coordinator: activeCoordinator,
        ctx: windowContexts.get(activeOwnerWindowId),
        nextRevision: configRevision,
      });
    } catch (_summaryError) {
      // 刷新摘要失败不中断正在进行的绑定，记为结构化诊断即可。
      void _summaryError;
      diagnostics.record({
        timestamp: now(),
        category: "bridge",
        code: "config_summary_refresh_failed",
      });
    }
  }

  function disposeBridge(): void {
    const prev = activeBridge;
    activeBridge = null;
    if (!prev) return;
    try {
      prev.dispose();
    } catch (_disposeErr) {
      // 宿主已退出时清理 attachment 容错。
      void _disposeErr;
    }
  }

  async function ensureBridgeAndCoordinator(windowId: number, binaryPath: string) {
    if (
      activeBridge &&
      activeOwnerWindowId === windowId &&
      activeCoordinator &&
      activeBinaryPath === binaryPath
    ) {
      return { bridge: activeBridge, coordinator: activeCoordinator };
    }
    if (activeCoordinator) {
      await activeCoordinator.dispose();
      activeCoordinator = null;
      activeBinaryPath = null;
    }
    disposeBridge();
    const bridge = buildBridge({
      attachment: options.attachLocalDesktopHost(windowId),
      callbacks: createAssistantBridgeCallbacks({
        getWindowContext: (id) => windowContexts.get(id),
        focusAndNavigateWindow: options.focusAndNavigateWindow,
        getCoordinator: () => activeCoordinator,
        hasBridge: () => Boolean(activeBridge),
        getActiveCuaTurnId: () => activeCuaTurnId,
        onVoiceConfigChanged: () => void pushConfigSummaryToAssistant(),
        onTakeoverUpdated: (next) => {
          activeTakeoverState = next;
        },
        onPendingApprovalChange: (id) => {
          pendingApprovalInteractionId = id;
        },
        emitState,
      }),
    });
    activeBridge = bridge;
    activeOwnerWindowId = windowId;
    activeBinaryPath = binaryPath;
    activeCoordinator = createDesktopAssistantCoordinator({
      binaryPath,
      hostPort: bridge.hostPort,
      captureLease,
      spawnProcess: options.spawnProcess,
      onStateChanged: () => {
        if (!activeCoordinator?.getActiveAssistantPid()) {
          status = "stopped";
          activeCuaTurnId = null;
          activeTakeoverState = null;
        }
        emitState();
      },
    });
    return { bridge, coordinator: activeCoordinator };
  }

  function failOpen(
    errorCode: DesktopAssistantOpenResult["errorCode"],
    errorMessage?: string,
  ): DesktopAssistantOpenResult {
    return {
      ok: false,
      errorCode,
      ...(errorMessage ? { errorMessage } : {}),
      snapshot: buildSnapshot(),
    };
  }

  async function openForWindow(
    windowId: number,
    request: DesktopAssistantOpenRequest = {},
  ): Promise<DesktopAssistantOpenResult> {
    const merged = mergeDesktopAssistantWindowContext(windowContexts.get(windowId), request);
    windowContexts.set(windowId, merged);

    if (!isLocalDesktopWorkspaceContext(merged)) {
      return failOpen("local_only", "Desktop assistant only supports local desktop workspaces");
    }

    const probeStatus =
      cachedProbe.status.state === "ready" && cachedProbe.binaryPath
        ? cachedProbe.status
        : await checkComponent();
    if (probeStatus.state !== "ready" || !cachedProbe.binaryPath) {
      return failOpen(
        probeStatus.state === "incompatible" ? "component_incompatible" : "component_missing",
        probeStatus.errorMessage,
      );
    }

    const startedAt = now();
    status = "starting";
    emitState();
    try {
      const { bridge, coordinator } = await ensureBridgeAndCoordinator(
        windowId,
        cachedProbe.binaryPath,
      );
      const workspacePath = merged.workspacePath!.trim();
      const workspaceIdentity = merged.workspaceIdentity?.trim();
      const pref = await bridge.readVoiceSummary({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
      });
      if (!pref.assistantEnabled) {
        status = "stopped";
        emitState();
        return failOpen("disabled", "Desktop assistant is disabled in Settings");
      }
      const resolved = resolveOpenBindingInputs({
        windowId,
        ownerHostId: bridge.ownerHostId,
        merged,
        pref,
        basenameFn: basename,
      });
      const extraArgs = buildAssistantWindowExtraArgs({
        platform,
        headless: request.headless,
        placement: pref.assistantPlacement,
        alwaysOnTop: pref.alwaysOnTop,
        progressDetail: pref.progressDetail,
      });
      const result = await coordinator.bindAndEnsureStarted(resolved.bindingTarget, { extraArgs });
      lastLocalWindowId = windowId;
      activeWorkspaceDisplayName = resolved.workspaceDisplayName;
      activeSessionDisplayName = resolved.sessionDisplayName;
      pendingApprovalInteractionId = null;
      status = "running";
      bridge.watchSession?.({
        workspacePath: resolved.workspacePath,
        ...(resolved.workspaceIdentity ? { workspaceIdentity: resolved.workspaceIdentity } : {}),
        sessionId: resolved.sessionId,
      });
      await pushConfigSummaryToAssistant();
      diagnostics.record({
        timestamp: now(),
        category: "launch",
        code: result.reusedProcess ? "assistant_reused" : "assistant_started",
        durationMs: Math.max(0, now() - startedAt),
        version: probeStatus.version ?? undefined,
      });
      emitState();
      return { ok: true, reused: result.reusedProcess, snapshot: buildSnapshot() };
    } catch (error) {
      status = "error";
      const message = error instanceof Error ? error.message : String(error);
      diagnostics.record({
        timestamp: now(),
        category: "launch",
        code: "launch_failed",
        durationMs: Math.max(0, now() - startedAt),
      });
      options.logger.warn("[desktop-assistant] launch failed:", message);
      emitState();
      return failOpen("launch_failed", message);
    }
  }

  async function closeAssistant(): Promise<void> {
    if (activeCoordinator) await activeCoordinator.stopProcess("owner_closed");
    disposeBridge();
    activeOwnerWindowId = null;
    activeCuaTurnId = null;
    activeTakeoverState = null;
    status = "stopped";
    emitState();
  }

  function onCuaOperationStateChanged(event: HostCuaOperationStateResponse): void {
    const next = applyCuaOperationStateUpdate({
      coordinator: activeCoordinator,
      event,
      activeCuaTurnId,
    });
    if (!next.changed) return;
    activeCuaTurnId = next.activeCuaTurnId;
    if (next.clearTakeover) activeTakeoverState = null;
    emitState();
  }

  function releaseOwner(windowId: number, hostExited: boolean): void {
    windowLeases.releaseAllForWindow(windowId);
    if (activeOwnerWindowId !== windowId) return;
    if (hostExited && activeBridge) activeCoordinator?.onOwnerHostExited(activeBridge.ownerHostId);
    else activeCoordinator?.onOwnerWindowClosed(windowId);
    disposeBridge();
    activeOwnerWindowId = null;
    activeCuaTurnId = null;
    emitState();
  }

  return {
    captureLease,
    getSnapshot: buildSnapshot,
    checkComponent,
    openForWindow,
    closeAssistant,
    syncWindowContext(windowId: number, context: DesktopAssistantWindowContext): void {
      const merged = mergeDesktopAssistantWindowContext(windowContexts.get(windowId), context);
      windowContexts.set(windowId, merged);
      if (isLocalDesktopWorkspaceContext(merged)) lastLocalWindowId = windowId;
      if (activeOwnerWindowId === windowId && activeCoordinator?.getActiveBinding())
        void pushConfigSummaryToAssistant();
    },
    setShortcutsStatus(next: {
      summonRegistered: boolean;
      voiceRegistered: boolean;
      takeoverRegistered: boolean;
    }): void {
      shortcutsStatus = next;
      emitState();
    },
    async triggerGlobalAction(action: "summon" | "toggleDictation" | "takeover"): Promise<boolean> {
      return dispatchGlobalAssistantShortcutAction({
        action,
        coordinator: activeCoordinator,
        bridge: activeBridge,
        activeCuaTurnId,
        activeOwnerWindowId,
        lastLocalWindowId,
        getWindowContext: (windowId) => windowContexts.get(windowId),
        openForWindow: (windowId) => openForWindow(windowId),
      });
    },
    onCuaOperationStateChanged,
    acquireMainWindowAudioLease: windowLeases.acquire,
    releaseMainWindowAudioLease: windowLeases.release,
    releaseAllAudioLeasesForWindow: windowLeases.releaseAllForWindow,
    onOwnerWindowMinimized: (windowId: number) =>
      activeCoordinator?.onOwnerWindowMinimized(windowId),
    onOwnerWindowClosed(windowId: number): void {
      windowContexts.delete(windowId);
      releaseOwner(windowId, false);
    },
    onOwnerHostExited: (windowId: number) => releaseOwner(windowId, true),
    async shutdown(): Promise<void> {
      const coord = activeCoordinator;
      activeCoordinator = null;
      activeBinaryPath = null;
      if (coord) await coord.dispose();
      disposeBridge();
      activeOwnerWindowId = null;
      status = "stopped";
    },
  };
}
