import {
  PlatformChannels,
  type DesktopAssistantComponentManageRequest,
  type DesktopAssistantComponentManageResult,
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
import { createDesktopAssistantOverlayRouter } from "./desktopAssistantOverlayRouter.js";
import { createLocalAudioCaptureLease } from "./localAudioCaptureLease.js";
import {
  createAssistantBridgeCallbacks,
  dispatchGlobalAssistantShortcutAction,
  pushAssistantConfigSummarySafely,
} from "./desktopAssistantMainControllerActions.js";
import { createDesktopAssistantP3Support } from "./desktopAssistantMainControllerP3.js";
import {
  buildDesktopAssistantSnapshot,
  createDiagnosticRingBuffer,
  createInitialComponentProbe,
  createWindowAudioLeaseTracker,
  mergeDesktopAssistantWindowContext,
  type DesktopAssistantHostBridgeLike,
  type DesktopAssistantMainControllerOptions as ControllerOptions,
} from "./desktopAssistantMainControllerHelpers.js";
import { executeDesktopAssistantOpenFlow } from "./desktopAssistantOpenFlow.js";

export type { DesktopAssistantHostBridgeLike } from "./desktopAssistantMainControllerHelpers.js";
export type DesktopAssistantMainControllerOptions = ControllerOptions & {
  readOverlayEnabled?: () => Promise<boolean>;
};

/** 管理组件自检、单实例协调器、窗口 Local Host 桥接、采音租约和脱敏诊断。 */
export function createDesktopAssistantMainController(
  options: DesktopAssistantMainControllerOptions,
) {
  const now = options.now ?? (() => Date.now());
  const platform = options.platform ?? process.platform;
  const runProbe = options.probeComponent ?? probeDesktopAssistantComponent;
  let discovery: ReturnType<typeof runProbe> | undefined;
  const buildBridge = options.createHostBridge ?? createDesktopAssistantHostBridge;
  const captureLease = createLocalAudioCaptureLease(() => void flushDeferredIfIdle());
  const windowContexts = new Map<number, DesktopAssistantWindowContext>();
  const overlay = createDesktopAssistantOverlayRouter({
    options,
    windowContexts,
    getProbe: () => discovery ?? Promise.resolve(cachedProbe),
    getCoordinator: () => activeCoordinator,
  });
  const diagnostics = createDiagnosticRingBuffer(32);
  const p3 = createDesktopAssistantP3Support({
    platform,
    arch: options.arch ?? process.arch,
    env: options.env ?? process.env,
    managedInstallDir: options.managedInstallDir,
    probeOptions: { ...options.probeOptions, managedInstallDir: options.managedInstallDir },
    verifyHandshake: options.verifyComponentHandshake,
    getDisplays: options.getDisplays,
    now,
  });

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
  let shortcutsStatus: DesktopAssistantRuntimeSnapshot["shortcutsStatus"];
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
      platformCapabilities: p3.getPlatformCapabilities({
        componentState: cachedProbe.status.state,
        shortcutsStatus,
      }),
      componentLifecycle: p3.getLifecycle(),
      metrics: p3.getMetrics(),
      boundsRecovered: p3.getBoundsRecovered(),
      captureLease,
      probe: cachedProbe,
      diagnostics: diagnostics.list(),
    });
  }

  const isAssistantBusy = (): boolean =>
    Boolean(activeCuaTurnId || captureLease.current()?.holderKind === "assistant");
  const emitState = () =>
    options.broadcastState(PlatformChannels.DesktopAssistantState, buildSnapshot());
  const flushDeferredIfIdle = () =>
    p3.flushDeferredUpgradeIfIdle(isAssistantBusy, async () => void (await checkComponent()));

  const windowLeases = createWindowAudioLeaseTracker(captureLease, emitState);

  async function checkComponent(): Promise<DesktopAssistantComponentStatus> {
    const current = runProbe({
      ...options.probeOptions,
      managedInstallDir: options.managedInstallDir,
    });
    discovery = current;
    const next = await current;
    if (current !== discovery) return cachedProbe.status;
    if (cachedProbe.binaryPath && next.binaryPath !== cachedProbe.binaryPath) overlay.clear();
    cachedProbe = next;
    await p3.refreshLifecycle(cachedProbe, isAssistantBusy);
    diagnostics.record(cachedProbe.diagnostic);
    emitState();
    return cachedProbe.status;
  }

  async function pushConfigSummaryToAssistant(): Promise<void> {
    if (!activeBridge || !activeCoordinator || activeOwnerWindowId === null) return;
    configRevision += 1;
    await pushAssistantConfigSummarySafely({
      bridge: activeBridge,
      coordinator: activeCoordinator,
      ctx: windowContexts.get(activeOwnerWindowId),
      nextRevision: configRevision,
      now,
      recordDiagnostic: (entry) => diagnostics.record(entry),
    });
  }

  function disposeBridge(prev = activeBridge): void {
    if (prev === activeBridge) activeBridge = null;
    try {
      prev?.dispose();
    } catch (_disposeErr) {
      // 宿主已退出时清理 attachment 容错。
      void _disposeErr;
    }
  }

  let closing: Promise<void> | undefined;
  async function ensureBridgeAndCoordinator(windowId: number, binaryPath: string) {
    if (closing) await closing;
    if (
      activeBridge &&
      activeOwnerWindowId === windowId &&
      activeCoordinator &&
      activeBinaryPath === binaryPath
    ) {
      return { bridge: activeBridge, coordinator: activeCoordinator };
    }
    await activeCoordinator?.dispose();
    activeCoordinator = null;
    activeBinaryPath = null;
    disposeBridge();
    const bridge = buildBridge({
      attachment: options.attachLocalDesktopHost(windowId),
      callbacks: createAssistantBridgeCallbacks({
        getWindowContext: (id) => windowContexts.get(id),
        focusAndNavigateWindow: options.focusAndNavigateWindow,
        onBoundsCommitted: async (rawBounds) => {
          const clamped = p3.validateBoundsCommit(rawBounds);
          await activeBridge?.persistAssistantBounds?.(clamped).catch(() => undefined);
          emitState();
        },
        getCoordinator: () => activeCoordinator,
        hasBridge: () => Boolean(activeBridge),
        getActiveCuaTurnId: () => activeCuaTurnId,
        onVoiceConfigChanged: () => void pushConfigSummaryToAssistant(),
        onTakeoverUpdated: (event) => {
          const next = event.state;
          overlay.onTakeover(windowId, event);
          activeTakeoverState = next;
          if (next === "unknown") p3.recordUnknownOutcome();
          if (next === "released") void flushDeferredIfIdle();
        },
        onPendingApprovalChange: (id) => {
          pendingApprovalInteractionId = id;
        },
        onSessionCreated: (target) => {
          // 草稿创建会话后只升级同一绑定，重新 open 会中断用户正在说的下一句。
          activeBridge?.watchSession?.(target);
          emitState();
        },
        onResetSession: (info) => {
          activeBridge?.stopWatchingSession?.();
          pendingApprovalInteractionId = null;
          activeCuaTurnId = null;
          activeTakeoverState = null;
          activeCoordinator?.resetToDraftSession(info);
          emitState();
        },
        onModelSelectionChanged: () => {
          options.broadcastSettingsChanged?.();
          void pushConfigSummaryToAssistant();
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

  const openForWindow = (
    windowId: number,
    request: DesktopAssistantOpenRequest = {},
  ): Promise<DesktopAssistantOpenResult> =>
    executeDesktopAssistantOpenFlow({
      windowId,
      request,
      platform,
      now,
      env: options.env,
      logger: options.logger,
      windowContexts,
      getProbe: () => cachedProbe,
      checkComponent,
      ensureBridgeAndCoordinator,
      p3,
      recordDiagnostic: (entry) => diagnostics.record(entry),
      setStatus: (next) => {
        status = next;
      },
      onOpened: (info) => {
        activeCuaTurnId = overlay.onBindingChanged(info.windowId);
        activeTakeoverState = null;
        lastLocalWindowId = info.windowId;
        activeWorkspaceDisplayName = info.workspaceDisplayName;
        activeSessionDisplayName = info.sessionDisplayName;
        pendingApprovalInteractionId = null;
      },
      pushConfigSummary: pushConfigSummaryToAssistant,
      emitState,
      buildSnapshot,
    });

  async function closeAssistant(): Promise<void> {
    overlay.clear();
    await activeCoordinator?.stopProcess("owner_closed");
    disposeBridge();
    activeOwnerWindowId = null;
    activeCuaTurnId = null;
    activeTakeoverState = null;
    status = "stopped";
    await flushDeferredIfIdle();
    emitState();
  }

  function recoverVisibleBounds(
    reason: "display_removed" | "user_reset",
  ): DesktopAssistantRuntimeSnapshot {
    p3.recoverVisibleBounds(reason, {
      sendBoundsUpdated: (x, y, r) => activeCoordinator?.sendBoundsUpdated(x, y, r),
      persistBounds: (b) => activeBridge?.persistAssistantBounds?.(b) ?? Promise.resolve(),
      recordDiagnostic: (code) =>
        diagnostics.record({ timestamp: now(), category: "lifecycle", code }),
      emitState,
    });
    return buildSnapshot();
  }

  const manageComponent = (
    request: DesktopAssistantComponentManageRequest,
  ): Promise<DesktopAssistantComponentManageResult> =>
    p3.manageComponent(request, {
      isBusy: isAssistantBusy,
      fallbackRepairSourcePath: cachedProbe.binaryPath,
      recheck: async () => void (await checkComponent()),
      snapshot: buildSnapshot,
      recordDiagnostic: (entry) => diagnostics.record(entry),
      emitState,
    });

  function onCuaOperationStateChanged(
    event: HostCuaOperationStateResponse,
    windowId = activeOwnerWindowId,
  ): void {
    const next = overlay.operation(event, windowId, activeCuaTurnId);
    if (!next?.changed) return;
    activeCuaTurnId = next.activeCuaTurnId;
    if (next.clearTakeover) activeTakeoverState = null;
    if (!activeCuaTurnId) void flushDeferredIfIdle();
    emitState();
  }

  function releaseOwner(windowId: number, hostExited: boolean): void {
    overlay.release(windowId, hostExited);
    windowLeases.releaseAllForWindow(windowId);
    if (activeOwnerWindowId !== windowId) return;
    const previous = activeBridge;
    if (hostExited && previous) {
      activeCoordinator?.onOwnerHostExited(previous.ownerHostId);
      disposeBridge();
    } else {
      // 原窗口关闭后需等精准停止发往原 Host，再释放 attachment。不得清理已重新打开的新桥。
      const released = activeCoordinator?.onOwnerWindowClosed(windowId);
      activeBridge = null;
      if (released) void released.finally(() => disposeBridge(previous));
      else disposeBridge(previous);
    }
    activeOwnerWindowId = null;
    activeCuaTurnId = null;
    emitState();
  }

  return {
    captureLease,
    getSnapshot: buildSnapshot,
    checkComponent,
    manageComponent,
    recoverVisibleBounds: () => recoverVisibleBounds("user_reset"),
    onDisplaysChanged: () => void recoverVisibleBounds("display_removed"),
    openForWindow,
    closeAssistant: () =>
      (closing ??= closeAssistant().finally(() => {
        closing = undefined;
      })),
    syncWindowContext(windowId: number, context: DesktopAssistantWindowContext): void {
      const previous = windowContexts.get(windowId);
      const merged = mergeDesktopAssistantWindowContext(previous, context);
      windowContexts.set(windowId, merged);
      overlay.syncContext(windowId, context);
      lastLocalWindowId = windowId;
      if (activeOwnerWindowId !== windowId || !activeCoordinator?.getActiveAssistantPid()) return;
      // 独立桌面助手已与主窗口项目/会话解耦：主窗口切换标签页、代码会话或切到远端 SSH 时
      // 绝不中断或重绑助手，仅同步最新主题配色、语言与助手设置摘要。
      void pushConfigSummaryToAssistant();
    },
    setShortcutsStatus(next: NonNullable<typeof shortcutsStatus>): void {
      shortcutsStatus = next;
      emitState();
    },
    triggerGlobalAction: (action: "summon" | "toggleDictation" | "takeover"): Promise<boolean> =>
      dispatchGlobalAssistantShortcutAction({
        action,
        getCoordinator: () => activeCoordinator,
        bridge: activeBridge,
        activeCuaTurnId,
        activeOwnerWindowId,
        lastLocalWindowId,
        getWindowContext: (windowId) => windowContexts.get(windowId),
        openForWindow: (windowId) => openForWindow(windowId),
      }),
    onCuaOperationStateChanged,
    onCuaOverlayEvent: overlay.onCuaOverlayEvent,
    emitOverlayEvent: overlay.emitOverlayEvent,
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
      await overlay.shutdown();
      const coord = activeCoordinator;
      activeCoordinator = null;
      activeBinaryPath = null;
      await coord?.dispose();
      disposeBridge();
      activeOwnerWindowId = null;
      status = "stopped";
    },
  };
}
