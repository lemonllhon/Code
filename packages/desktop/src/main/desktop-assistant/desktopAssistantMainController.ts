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
import type { DesktopAssistantNavDestination } from "@lcode/shared/desktop-assistant";
import type { CuaTakeoverState } from "@lcode/shared/lcode-protocol-v4";
import { probeDesktopAssistantComponent } from "./desktopAssistantComponentProbe.js";
import { createDesktopAssistantCoordinator } from "./desktopAssistantCoordinator.js";
import { createDesktopAssistantHostBridge } from "./desktopAssistantHostBridge.js";
import { createLocalAudioCaptureLease } from "./localAudioCaptureLease.js";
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
      const summary = await activeBridge.readVoiceSummary();
      const ctx = windowContexts.get(activeOwnerWindowId);
      configRevision += 1;
      activeCoordinator.sendConfigSummary({
        configRevision,
        theme: ctx?.theme ?? "dark",
        locale: ctx?.locale ?? summary.locale,
        ...(ctx?.modelDisplayName ? { modelDisplayName: ctx.modelDisplayName } : {}),
        voiceSummary: summary.voiceSummary,
        computerUseSummary: { enabled: true, helperCompatible: true, permissionsReady: true },
        // P1 严格只开放 ask；look/act 留待 P2。
        modeCapabilities: { ask: true, look: false, act: false },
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

  function handleTakeoverBroadcast(event: CuaTakeoverState): void {
    const binding = activeCoordinator?.getActiveBinding();
    if (!binding || !activeBridge) return;
    if (binding.workspaceKey !== event.workspaceKey || binding.sessionId !== event.sessionId)
      return;
    activeTakeoverState = event.state;
    activeCoordinator?.projectProgress({
      ownerHostId: binding.ownerHostId,
      workspaceKey: binding.workspaceKey,
      sessionId: binding.sessionId,
      phase: event.state === "released" ? "idle" : "running",
      ...(activeCuaTurnId
        ? { cuaTurn: { turnId: activeCuaTurnId, toolCallId: event.toolCallId ?? "cua" } }
        : {}),
      takeoverState: event,
    });
    emitState();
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

    const attachment = options.attachLocalDesktopHost(windowId);
    const bridge = buildBridge({
      attachment,
      callbacks: {
        onNavigate: async ({ ownerWindowId, destination }) => {
          const ctx = windowContexts.get(ownerWindowId);
          const accepted = options.focusAndNavigateWindow(ownerWindowId, {
            destination: destination as DesktopAssistantNavDestination,
            ...(ctx?.workspacePath ? { workspacePath: ctx.workspacePath } : {}),
            ...(ctx?.sessionId ? { sessionId: ctx.sessionId } : {}),
          });
          return accepted
            ? { accepted: true }
            : { accepted: false, reasonCode: "window_not_found" };
        },
        onDictationEvent: (event) => {
          activeCoordinator?.forwardDictationEvent(event);
        },
        onVoiceConfigChanged: () => {
          void pushConfigSummaryToAssistant();
        },
        onTakeoverState: handleTakeoverBroadcast,
      },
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

  async function openForWindow(
    windowId: number,
    request: DesktopAssistantOpenRequest = {},
  ): Promise<DesktopAssistantOpenResult> {
    const merged = mergeDesktopAssistantWindowContext(windowContexts.get(windowId), request);
    windowContexts.set(windowId, merged);

    if (!isLocalDesktopWorkspaceContext(merged)) {
      return {
        ok: false,
        errorCode: "local_only",
        errorMessage: "Desktop assistant only supports local desktop workspaces",
        snapshot: buildSnapshot(),
      };
    }

    const probeStatus =
      cachedProbe.status.state === "ready" && cachedProbe.binaryPath
        ? cachedProbe.status
        : await checkComponent();
    if (probeStatus.state !== "ready" || !cachedProbe.binaryPath) {
      return {
        ok: false,
        errorCode:
          probeStatus.state === "incompatible" ? "component_incompatible" : "component_missing",
        errorMessage: probeStatus.errorMessage,
        snapshot: buildSnapshot(),
      };
    }

    const startedAt = now();
    status = "starting";
    emitState();
    try {
      const { bridge, coordinator } = await ensureBridgeAndCoordinator(
        windowId,
        cachedProbe.binaryPath,
      );
      const pref = await bridge.readVoiceSummary();
      if (!pref.assistantEnabled) {
        status = "stopped";
        emitState();
        return {
          ok: false,
          errorCode: "disabled",
          errorMessage: "Desktop assistant is disabled in Settings",
          snapshot: buildSnapshot(),
        };
      }
      const workspacePath = merged.workspacePath!.trim();
      const workspaceIdentity = merged.workspaceIdentity?.trim();
      const sessionId = merged.sessionId?.trim() || "draft-local-session";
      const workspaceDisplayName =
        merged.workspaceDisplayName?.trim() || basename(workspacePath) || workspacePath;
      const sessionDisplayName = merged.sessionDisplayName?.trim() || "Current session";
      const extraArgs = buildAssistantWindowExtraArgs({
        platform,
        headless: request.headless,
        placement: pref.assistantPlacement,
        alwaysOnTop: pref.alwaysOnTop,
        progressDetail: pref.progressDetail,
      });

      const result = await coordinator.bindAndEnsureStarted(
        {
          ownerWindowId: windowId,
          ownerHostId: bridge.ownerHostId,
          workspacePath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
          clientMode: "desktop-continuous",
          sessionId,
          workspaceDisplayName,
          sessionDisplayName,
          modeCapabilities: { ask: true, look: false, act: false },
        },
        { extraArgs },
      );
      activeWorkspaceDisplayName = workspaceDisplayName;
      activeSessionDisplayName = sessionDisplayName;
      status = "running";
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
      return {
        ok: false,
        errorCode: "launch_failed",
        errorMessage: message,
        snapshot: buildSnapshot(),
      };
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
    const binding = activeCoordinator?.getActiveBinding();
    if (!binding) return;
    if (event.active && event.turnId && event.sessionId === binding.sessionId) {
      activeCuaTurnId = event.turnId;
      activeTakeoverState = null;
      activeCoordinator?.projectProgress({
        ownerHostId: binding.ownerHostId,
        workspaceKey: binding.workspaceKey,
        sessionId: binding.sessionId,
        phase: "running",
        cuaTurn: { turnId: event.turnId, toolCallId: "cua" },
      });
      emitState();
    } else if (!event.active && activeCuaTurnId) {
      activeCuaTurnId = null;
      activeCoordinator?.projectProgress({
        ownerHostId: binding.ownerHostId,
        workspaceKey: binding.workspaceKey,
        sessionId: binding.sessionId,
        phase: "idle",
      });
      emitState();
    }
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
      windowContexts.set(
        windowId,
        mergeDesktopAssistantWindowContext(windowContexts.get(windowId), context),
      );
      if (activeOwnerWindowId === windowId && activeCoordinator?.getActiveBinding())
        void pushConfigSummaryToAssistant();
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
