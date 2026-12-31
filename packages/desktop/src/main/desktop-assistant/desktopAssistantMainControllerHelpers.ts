import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  isRemoteWorkspaceIdentity,
  type DesktopAssistantComponentLifecycle,
  type DesktopAssistantDiagnosticEntry,
  type DesktopAssistantLatencyMetrics,
  type DesktopAssistantNavigationEvent,
  type DesktopAssistantPlatformCapabilities,
  type DesktopAssistantRuntimeSnapshot,
  type DesktopAssistantWindowBounds,
  type DesktopAssistantWindowContext,
  type LocalAudioCaptureLeaseAcquireRequest,
  type LocalAudioCaptureLeaseAcquireResult,
  type LocalAudioCaptureLeaseReleaseRequest,
  type ModelSelection,
} from "@lcode/shared";

export const STANDALONE_ASSISTANT_WORKSPACE_NAME = "LCode Dive";

/** 解析桌面助手专属独立本地工作目录（与主窗口业务项目彻底解耦）。 */
export function resolveStandaloneAssistantWorkspacePath(env?: NodeJS.ProcessEnv): string {
  const override = env?.LCODE_DESKTOP_ASSISTANT_WORKSPACE?.trim();
  if (override) return override;
  return join(homedir(), ".lcode", "desktop-assistant");
}

export async function ensureStandaloneAssistantWorkspaceDir(
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  const dir = resolveStandaloneAssistantWorkspacePath(env);
  await mkdir(dir, { recursive: true }).catch(() => undefined);
  return dir;
}
import type {
  DesktopAssistantModelOption,
  DesktopAssistantSelectedModel,
} from "@lcode/shared/desktop-assistant";
import type { CuaTakeoverState } from "@lcode/shared/lcode-protocol-v4";
import type {
  ComponentProbeOptions,
  ComponentProbeResult,
} from "./desktopAssistantComponentProbe.js";
import type { DesktopDisplayDescriptor } from "./desktopAssistantDisplayBounds.js";
import type {
  createDesktopAssistantHostBridge,
  LocalHostAttachmentHandle,
} from "./desktopAssistantHostBridge.js";
import type { DesktopAssistantHostPort } from "./desktopAssistantMessageRouter.js";
import type {
  AssistantBridgeTransport,
  SpawnAssistantBridgeOptions,
} from "./desktopAssistantProcessTransport.js";
import type { createLocalAudioCaptureLease } from "./localAudioCaptureLease.js";

export interface DesktopAssistantHostBridgeLike {
  readonly ownerHostId: string;
  readonly hostPort: DesktopAssistantHostPort;
  readVoiceSummary(scope?: { workspacePath: string; workspaceIdentity?: string }): Promise<{
    locale: "zh-CN" | "en-US";
    voiceSummary: {
      enabled: boolean;
      available: boolean;
      primaryChannelLabel?: string;
      fallbackCount: number;
    };
    computerUseCapabilities?: {
      cuaEnabled: boolean;
      helperCompatible: boolean;
      permissionsReady: boolean;
      pointerContextAvailable: boolean;
      reason?: string;
    };
    assistantPlacement: "top" | "bottom" | "floating";
    alwaysOnTop: boolean;
    progressDetail: "compact" | "detailed";
    assistantEnabled: boolean;
    assistantPrefs?: {
      voiceAutoSubmit: boolean;
      smoothActionMode: boolean;
      vadSilenceAutoStop: boolean;
      overlayEnabled: boolean;
    };
    modelSelection?: ModelSelection;
    modelDisplayName?: string;
    defaultModelDisplayName?: string;
    selectedModel?: DesktopAssistantSelectedModel;
    modelOptions?: DesktopAssistantModelOption[];
    bounds?: DesktopAssistantWindowBounds;
  }>;
  persistAssistantBounds?(bounds: DesktopAssistantWindowBounds): Promise<void>;
  watchSession?(target: {
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId: string;
  }): void;
  stopWatchingSession?(): void;
  dispose(): void;
}

export interface DesktopAssistantMainControllerOptions {
  logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
  probeOptions?: ComponentProbeOptions;
  probeComponent?: (options?: ComponentProbeOptions) => Promise<ComponentProbeResult>;
  attachLocalDesktopHost: (windowId: number) => LocalHostAttachmentHandle;
  createHostBridge?: (params: {
    attachment: LocalHostAttachmentHandle;
    callbacks: Parameters<typeof createDesktopAssistantHostBridge>[0]["callbacks"];
  }) => DesktopAssistantHostBridgeLike;
  spawnProcess?: (options: SpawnAssistantBridgeOptions) => AssistantBridgeTransport;
  focusAndNavigateWindow: (windowId: number, event: DesktopAssistantNavigationEvent) => boolean;
  broadcastState: (channel: string, snapshot: DesktopAssistantRuntimeSnapshot) => void;
  broadcastSettingsChanged?: () => void;
  managedInstallDir?: string;
  getDisplays?: () => readonly DesktopDisplayDescriptor[];
  verifyComponentHandshake?: (binaryPath: string) => Promise<boolean>;
  now?: () => number;
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
}

export function createInitialComponentProbe(): ComponentProbeResult {
  return {
    binaryPath: null,
    status: {
      state: "missing",
      version: null,
      protocolVersion: null,
      expectedProtocolVersion: 1,
      binarySource: "none",
      offlineReady: false,
      hasExecutor: false,
      checkedAt: 0,
      errorCode: "not_checked",
    },
    diagnostic: {
      timestamp: 0,
      category: "component",
      code: "not_checked",
    },
  };
}

export function isLocalDesktopWorkspaceContext(ctx: DesktopAssistantWindowContext): boolean {
  const workspacePath = ctx.workspacePath?.trim() ?? "";
  const workspaceIdentity = ctx.workspaceIdentity?.trim();
  const remoteSessionId = ctx.remoteSessionId?.trim();
  return Boolean(
    workspacePath && !remoteSessionId && !isRemoteWorkspaceIdentity(workspaceIdentity ?? ""),
  );
}

/**
 * 合并窗口上下文：一旦传入新的 workspacePath，即视作切换到该工作区快照，
 * 必须清掉上一标签残留的 workspaceIdentity / remoteSessionId，防止从远端切回本地后仍被误判为远端。
 */
export function mergeDesktopAssistantWindowContext(
  previous: DesktopAssistantWindowContext | undefined,
  incoming: DesktopAssistantWindowContext,
): DesktopAssistantWindowContext {
  if (incoming.workspacePath !== undefined) {
    return {
      ...(previous?.theme ? { theme: previous.theme } : {}),
      ...(previous?.themeTokens ? { themeTokens: previous.themeTokens } : {}),
      ...(previous?.locale ? { locale: previous.locale } : {}),
      ...incoming,
    };
  }
  return { ...previous, ...incoming };
}

export function buildAssistantWindowExtraArgs(params: {
  platform: NodeJS.Platform;
  headless?: boolean;
  placement: "top" | "bottom" | "floating";
  alwaysOnTop: boolean;
  progressDetail: "compact" | "detailed";
  bounds?: { x: number; y: number };
}): string[] {
  if (params.headless === true || params.platform !== "win32") return [];
  return [
    "--window",
    "--placement",
    params.placement,
    "--always-on-top",
    String(params.alwaysOnTop),
    "--detail",
    params.progressDetail,
    ...(params.bounds
      ? ["--x", String(Math.round(params.bounds.x)), "--y", String(Math.round(params.bounds.y))]
      : []),
  ];
}

export function buildDesktopAssistantSnapshot(params: {
  status: DesktopAssistantRuntimeSnapshot["status"];
  pid: number | null;
  binding: {
    bindingId: string;
    bindingGeneration: number;
    ownerWindowId: number;
  } | null;
  workspaceDisplayName?: string;
  sessionDisplayName?: string;
  activeCuaTurnId: string | null;
  takeoverState: CuaTakeoverState["state"] | null;
  pendingApprovalInteractionId?: string | null;
  shortcutsStatus?: {
    summonRegistered: boolean;
    voiceRegistered: boolean;
    takeoverRegistered: boolean;
  };
  platformCapabilities?: DesktopAssistantPlatformCapabilities;
  componentLifecycle?: DesktopAssistantComponentLifecycle;
  metrics?: DesktopAssistantLatencyMetrics;
  boundsRecovered?: boolean;
  captureLease: ReturnType<typeof createLocalAudioCaptureLease>;
  probe: ComponentProbeResult;
  diagnostics: readonly DesktopAssistantDiagnosticEntry[];
}): DesktopAssistantRuntimeSnapshot {
  const leaseHolder = params.captureLease.current();
  const resolvedStatus: DesktopAssistantRuntimeSnapshot["status"] =
    params.pid && params.binding
      ? "running"
      : params.status === "starting"
        ? "starting"
        : params.status === "error"
          ? "error"
          : "stopped";
  return {
    status: resolvedStatus,
    pid: params.pid,
    ownerWindowId: params.binding?.ownerWindowId ?? null,
    bindingId: params.binding?.bindingId ?? null,
    bindingGeneration: params.binding?.bindingGeneration ?? 0,
    ...(params.workspaceDisplayName ? { workspaceDisplayName: params.workspaceDisplayName } : {}),
    ...(params.sessionDisplayName ? { sessionDisplayName: params.sessionDisplayName } : {}),
    activeCuaTurnId: params.activeCuaTurnId,
    takeoverState: params.takeoverState,
    ...(params.pendingApprovalInteractionId !== undefined
      ? { pendingApprovalInteractionId: params.pendingApprovalInteractionId }
      : {}),
    ...(params.shortcutsStatus ? { shortcutsStatus: params.shortcutsStatus } : {}),
    ...(params.platformCapabilities ? { platformCapabilities: params.platformCapabilities } : {}),
    ...(params.componentLifecycle ? { componentLifecycle: params.componentLifecycle } : {}),
    ...(params.metrics ? { metrics: params.metrics } : {}),
    ...(params.boundsRecovered !== undefined ? { boundsRecovered: params.boundsRecovered } : {}),
    audioLeaseHolder: leaseHolder
      ? {
          ownerKind: leaseHolder.holderKind === "assistant" ? "assistant" : "main-window",
          ownerId: leaseHolder.holderId,
        }
      : null,
    component: params.probe.status,
    diagnostics: [...params.diagnostics],
  };
}

export function createDiagnosticRingBuffer(limit = 32) {
  const items: DesktopAssistantDiagnosticEntry[] = [];
  return {
    record(entry: DesktopAssistantDiagnosticEntry): void {
      items.push(entry);
      while (items.length > limit) items.shift();
    },
    list(): readonly DesktopAssistantDiagnosticEntry[] {
      return items;
    },
  };
}

export function createWindowAudioLeaseTracker(
  captureLease: ReturnType<typeof createLocalAudioCaptureLease>,
  onChanged: () => void,
) {
  const grantsByClientLeaseId = new Map<
    string,
    { windowId: number; leaseId: string; generation: number }
  >();

  return {
    acquire(
      windowId: number,
      request: LocalAudioCaptureLeaseAcquireRequest,
    ): LocalAudioCaptureLeaseAcquireResult {
      const result = captureLease.acquire({
        holderKind: "window",
        holderId: `window-${windowId}`,
      });
      if (result.acquired) {
        grantsByClientLeaseId.set(request.leaseId, {
          windowId,
          leaseId: result.leaseId,
          generation: result.generation,
        });
        onChanged();
        return { granted: true };
      }
      return {
        granted: false,
        holder: {
          ownerKind: result.holderKind === "assistant" ? "assistant" : "main-window",
          ownerId: result.holderId,
        },
      };
    },
    release(windowId: number, request: LocalAudioCaptureLeaseReleaseRequest): void {
      const grant = grantsByClientLeaseId.get(request.leaseId);
      if (!grant || grant.windowId !== windowId) return;
      grantsByClientLeaseId.delete(request.leaseId);
      const released = captureLease.release({
        leaseId: grant.leaseId,
        generation: grant.generation,
      });
      if (released) onChanged();
    },
    releaseAllForWindow(windowId: number): void {
      for (const [key, grant] of Array.from(grantsByClientLeaseId.entries())) {
        if (grant.windowId === windowId) grantsByClientLeaseId.delete(key);
      }
      const released = captureLease.releaseByHolder("window", `window-${windowId}`);
      if (released) onChanged();
    },
  };
}
