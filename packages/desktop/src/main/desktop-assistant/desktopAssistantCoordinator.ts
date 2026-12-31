import { randomUUID } from "node:crypto";
import type {
  DesktopAssistantBridgeErrorCode,
  DesktopAssistantModeCapabilities,
  DesktopAssistantOverlayEventPayload,
  HostToAssistantMessage,
} from "@lcode/shared/desktop-assistant";
import semver from "semver";
import { createLocalAudioCaptureLease } from "./localAudioCaptureLease.js";
import { createDesktopAssistantDictationRelay } from "./desktopAssistantDictationRelay.js";
import {
  assertLocalDesktopAssistantBinding,
  buildAssistantProgressFrame,
  type AssistantProgressUpdate,
} from "./desktopAssistantHostBridgeHelpers.js";
import {
  createDesktopAssistantMessageRouter,
  type ActiveBindingState,
  type DesktopAssistantHostPort,
} from "./desktopAssistantMessageRouter.js";
import {
  spawnAssistantBridgeProcess,
  type AssistantBridgeTransport,
  type SpawnAssistantBridgeOptions,
} from "./desktopAssistantProcessTransport.js";

export type { DesktopAssistantHostPort } from "./desktopAssistantMessageRouter.js";

export interface DesktopAssistantBindingTarget {
  ownerWindowId: number;
  ownerHostId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  clientMode: "desktop-continuous" | "web-remote-replayable";
  sessionId: string;
  workspaceDisplayName: string;
  sessionDisplayName: string;
  modeCapabilities: DesktopAssistantModeCapabilities;
}

export interface DesktopAssistantCoordinatorOptions {
  binaryPath: string;
  hostPort: DesktopAssistantHostPort;
  captureLease?: ReturnType<typeof createLocalAudioCaptureLease>;
  spawnProcess?: (options: SpawnAssistantBridgeOptions) => AssistantBridgeTransport;
  extraEnv?: Record<string, string>;
  onStateChanged?: () => void;
}

/**
 * Desktop Main 侧桌面助手单例、窗口/Host 绑定与异常退出清理协调器。
 */
export function createDesktopAssistantCoordinator(options: DesktopAssistantCoordinatorOptions) {
  const captureLease = options.captureLease ?? createLocalAudioCaptureLease();
  const spawnProcess = options.spawnProcess ?? spawnAssistantBridgeProcess;
  const assistantHolderId = `assistant-${randomUUID()}`;

  let bindingGeneration = 0;
  let overlaySeq = 0;
  let binding: ActiveBindingState | null = null;
  let transport: AssistantBridgeTransport | null = null;
  let expectedNonce: string | null = null;
  let handshakeComplete = false;
  let supportsDetails = false;
  let disposed = false;
  const readyListeners = new Set<() => void>();

  const send = (message: HostToAssistantMessage) => transport?.send(message);
  const sendError = (code: DesktopAssistantBridgeErrorCode, message: string, requestId?: string) =>
    send({ type: "host.error", ...(requestId ? { requestId } : {}), code, message });
  const matchesActiveBinding = (bindingId: string, generation: number): boolean =>
    Boolean(
      binding?.hostAlive &&
      binding.bindingId === bindingId &&
      binding.bindingGeneration === generation,
    );

  const dictation = createDesktopAssistantDictationRelay({
    assistantHolderId,
    captureLease,
    port: options.hostPort,
    send,
    sendError,
    isBindingCurrent: matchesActiveBinding,
  });

  const routeMessage = createDesktopAssistantMessageRouter({
    hostPort: options.hostPort,
    dictation,
    getBinding: () => binding,
    getExpectedNonce: () => expectedNonce,
    isHandshakeComplete: () => handshakeComplete,
    markHandshakeComplete: (assistantVersion) => {
      // 旧组件严格拒绝未知字段，能力只取已通过 nonce 校验的实际进程版本。
      supportsDetails = Boolean(
        semver.valid(assistantVersion) && semver.gte(assistantVersion, "0.3.0"),
      );
      handshakeComplete = true;
      for (const listener of Array.from(readyListeners)) listener();
      readyListeners.clear();
    },
    matchesActiveBinding,
    send,
    sendError,
  });

  async function triggerCrashTakeoverIfNeeded(lostBinding: ActiveBindingState): Promise<void> {
    if (!lostBinding.hostAlive || !lostBinding.activeCuaTurn) return;
    try {
      await options.hostPort.takeOverComputerUse({
        ownerHostId: lostBinding.ownerHostId,
        workspacePath: lostBinding.workspacePath,
        workspaceIdentity: lostBinding.workspaceIdentity,
        sessionId: lostBinding.sessionId,
        expectedTurnId: lostBinding.activeCuaTurn.turnId,
        clientId: `desktop-assistant-disconnect-${lostBinding.bindingId}`,
      });
    } catch (_takeoverBestEffort) {
      // 原 Host 并发退出或释放未确认时结果保留为 unknown，绝不转交其他窗口。
      void _takeoverBestEffort;
    }
  }

  async function bindAndEnsureStarted(
    target: DesktopAssistantBindingTarget,
    launchOptions?: { extraArgs?: string[] },
  ): Promise<{
    bindingId: string;
    bindingGeneration: number;
    reusedProcess: boolean;
  }> {
    if (disposed) throw new Error("Desktop assistant coordinator disposed");
    assertLocalDesktopAssistantBinding(target);
    await dictation.cancelActive(true);
    bindingGeneration += 1;
    const nextBinding: ActiveBindingState = {
      bindingId: randomUUID(),
      bindingGeneration,
      ownerWindowId: target.ownerWindowId,
      ownerHostId: target.ownerHostId,
      workspacePath: target.workspacePath,
      workspaceIdentity: target.workspaceIdentity,
      workspaceKey: target.workspaceIdentity?.trim() || target.workspacePath,
      sessionId: target.sessionId,
      workspaceDisplayName: target.workspaceDisplayName,
      sessionDisplayName: target.sessionDisplayName,
      modeCapabilities: { ...target.modeCapabilities },
      hostAlive: true,
      progressSeq: 0,
      seenRequests: new Map(),
    };
    binding = nextBinding;

    if (transport) {
      send({
        type: "host.bindingUpdated",
        bindingId: nextBinding.bindingId,
        bindingGeneration: nextBinding.bindingGeneration,
        state: "bound",
        workspaceDisplayName: nextBinding.workspaceDisplayName,
        sessionDisplayName: nextBinding.sessionDisplayName,
        modeCapabilities: nextBinding.modeCapabilities,
      });
      return {
        bindingId: nextBinding.bindingId,
        bindingGeneration: nextBinding.bindingGeneration,
        reusedProcess: true,
      };
    }

    const nonce = randomUUID();
    expectedNonce = nonce;
    handshakeComplete = false;
    supportsDetails = false;
    const spawned = spawnProcess({
      binaryPath: options.binaryPath,
      nonce,
      extraArgs: launchOptions?.extraArgs,
      extraEnv: options.extraEnv,
      onMessage: routeMessage,
      onProtocolError: ({ code, message }) => sendError(code, message),
      onExit: ({ expected }) => {
        if (transport !== spawned) return;
        transport = null;
        handshakeComplete = false;
        expectedNonce = null;
        captureLease.releaseByHolder("assistant", assistantHolderId);
        const lostBinding = binding;
        if (lostBinding && !expected) {
          bindingGeneration += 1;
          binding = null;
          void dictation
            .cancelActive(lostBinding.hostAlive)
            .then(() => triggerCrashTakeoverIfNeeded(lostBinding));
        }
        options.onStateChanged?.();
      },
    });
    transport = spawned;

    await new Promise<void>((resolve, reject) => {
      if (handshakeComplete) return resolve();
      const onReady = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        readyListeners.delete(onReady);
        reject(new Error("Desktop assistant handshake timed out"));
      }, 5_000);
      timer.unref?.();
      readyListeners.add(onReady);
      void spawned.exited.then(() => {
        if (readyListeners.delete(onReady)) {
          clearTimeout(timer);
          reject(new Error("Desktop assistant exited before handshake"));
        }
      });
    });

    options.onStateChanged?.();
    return {
      bindingId: nextBinding.bindingId,
      bindingGeneration: nextBinding.bindingGeneration,
      reusedProcess: false,
    };
  }

  function invalidateBinding(reason: string, hostStillAlive: boolean): void {
    const previous = binding;
    if (!previous) return;
    previous.hostAlive = hostStillAlive;
    bindingGeneration += 1;
    binding = null;
    void dictation.cancelActive(hostStillAlive);
    send({
      type: "host.bindingUpdated",
      bindingId: previous.bindingId,
      bindingGeneration,
      state: "invalidated",
      reason,
      modeCapabilities: { ask: false, look: false, act: false },
    });
    options.onStateChanged?.();
  }

  function sendConfigSummary(
    summary: Omit<
      Extract<HostToAssistantMessage, { type: "host.configSummary" }>,
      "type" | "bindingId" | "bindingGeneration"
    >,
  ): boolean {
    if (!binding?.hostAlive || !transport) return false;
    binding.modeCapabilities = { ...summary.modeCapabilities };
    return transport.send({
      type: "host.configSummary",
      bindingId: binding.bindingId,
      bindingGeneration: binding.bindingGeneration,
      ...summary,
    });
  }

  function sendShortcutAction(
    action: Extract<HostToAssistantMessage, { type: "host.shortcutAction" }>["action"],
    triggerMode?: Extract<HostToAssistantMessage, { type: "host.shortcutAction" }>["triggerMode"],
  ): boolean {
    if (!handshakeComplete || !binding?.hostAlive || !transport) return false;
    return transport.send({
      type: "host.shortcutAction",
      bindingId: binding.bindingId,
      bindingGeneration: binding.bindingGeneration,
      action,
      ...(triggerMode ? { triggerMode } : {}),
    });
  }

  function sendBoundsUpdated(
    x: number,
    y: number,
    reason: Extract<HostToAssistantMessage, { type: "host.boundsUpdated" }>["reason"],
  ): boolean {
    if (!binding?.hostAlive || !transport) return false;
    return transport.send({
      type: "host.boundsUpdated",
      bindingId: binding.bindingId,
      bindingGeneration: binding.bindingGeneration,
      x: Math.round(x),
      y: Math.round(y),
      reason,
    });
  }

  function sendOverlayEvent(event: DesktopAssistantOverlayEventPayload): boolean {
    if (!binding?.hostAlive || !transport) return false;
    overlaySeq += 1;
    return transport.send({
      type: "host.overlayEvent",
      bindingId: binding.bindingId,
      bindingGeneration: binding.bindingGeneration,
      seq: overlaySeq,
      event,
    });
  }

  async function stopProcess(
    reason: Extract<HostToAssistantMessage, { type: "host.shutdown" }>["reason"] = "owner_closed",
  ): Promise<void> {
    invalidateBinding(reason, false);
    const active = transport;
    transport = null;
    if (active) await active.shutdown(reason);
    options.onStateChanged?.();
  }

  return {
    captureLease,
    bindAndEnsureStarted,
    sendConfigSummary,
    sendShortcutAction,
    sendBoundsUpdated,
    sendOverlayEvent,
    forwardDictationEvent: dictation.forwardEvent,
    stopProcess,
    onOwnerWindowMinimized(_windowId: number): void {
      // 主窗口最小化保持助手绑定与接管入口存活。
    },
    onOwnerWindowClosed(windowId: number): void {
      if (binding?.ownerWindowId === windowId) invalidateBinding("owner_window_closed", false);
    },
    onOwnerContextChanged(windowId: number): void {
      if (binding?.ownerWindowId === windowId) invalidateBinding("owner_context_changed", true);
    },
    onOwnerHostExited(hostId: string): void {
      if (binding?.ownerHostId === hostId) invalidateBinding("owner_host_exited", false);
    },
    promoteDraftSession(info: { workspacePath: string; workspaceIdentity?: string; sessionId: string; bindingId: string; bindingGeneration: number }): boolean {
      const sessionId = info.sessionId.trim();
      if (!binding || !matchesActiveBinding(info.bindingId, info.bindingGeneration) || binding.workspaceKey !== (info.workspaceIdentity?.trim() || info.workspacePath) || binding.sessionId !== "draft-local-session" || !sessionId || sessionId === "draft-local-session") return false;
      binding.sessionId = sessionId;
      return true;
    },
    resetToDraftSession(info: { bindingId: string; bindingGeneration: number }): boolean {
      if (!binding || !matchesActiveBinding(info.bindingId, info.bindingGeneration)) return false;
      binding.sessionId = "draft-local-session";
      binding.activeCuaTurn = undefined;
      binding.progressSeq += 1;
      const cleared = buildAssistantProgressFrame(binding, { phase: "idle" }, supportsDetails);
      binding.latestProgress = cleared;
      transport?.send(cleared);
      return true;
    },
    projectProgress(
      update: AssistantProgressUpdate & {
        ownerHostId: string;
        workspaceKey: string;
        sessionId: string;
      },
    ): boolean {
      if (
        !binding ||
        !binding.hostAlive ||
        binding.ownerHostId !== update.ownerHostId ||
        binding.workspaceKey !== update.workspaceKey ||
        binding.sessionId !== update.sessionId
      ) {
        return false;
      }
      binding.activeCuaTurn = update.cuaTurn;
      binding.progressSeq += 1;
      const frame = buildAssistantProgressFrame(binding, update, supportsDetails);
      binding.latestProgress = frame;
      return transport?.send(frame) ?? false;
    },
    getActiveBinding: () =>
      binding
        ? {
            bindingId: binding.bindingId,
            bindingGeneration: binding.bindingGeneration,
            ownerWindowId: binding.ownerWindowId,
            ownerHostId: binding.ownerHostId,
            workspacePath: binding.workspacePath,
            workspaceKey: binding.workspaceKey,
            sessionId: binding.sessionId,
          }
        : null,
    getActiveAssistantPid: () => transport?.pid ?? null,
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      await stopProcess("app_quit");
    },
  };
}
