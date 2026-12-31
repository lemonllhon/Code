import type { DesktopAssistantOpenResult, DesktopAssistantWindowContext } from "@lcode/shared";
import type { CuaTakeoverState } from "@lcode/shared/lcode-protocol-v4";
import type { createDesktopAssistantCoordinator } from "./desktopAssistantCoordinator.js";
import {
  resolveModeCapabilitiesFromCua,
  type DesktopAssistantHostBridgeCallbacks,
} from "./desktopAssistantHostBridge.js";
import {
  isLocalDesktopWorkspaceContext,
  type DesktopAssistantHostBridgeLike,
} from "./desktopAssistantMainControllerHelpers.js";
import type { ProjectedSessionProgressUpdate } from "./desktopAssistantSessionProjection.js";

export async function pushAssistantConfigSummary(params: {
  bridge: DesktopAssistantHostBridgeLike;
  coordinator: ReturnType<typeof createDesktopAssistantCoordinator>;
  ctx?: DesktopAssistantWindowContext;
  nextRevision: number;
}): Promise<boolean> {
  const summary = await params.bridge.readVoiceSummary(
    params.ctx?.workspacePath
      ? {
          workspacePath: params.ctx.workspacePath,
          ...(params.ctx.workspaceIdentity
            ? { workspaceIdentity: params.ctx.workspaceIdentity }
            : {}),
        }
      : undefined,
  );
  const cua = summary.computerUseCapabilities;
  const modeCapabilities = resolveModeCapabilitiesFromCua(
    cua ? { ...cua, pointerContextAvailable: cua.pointerContextAvailable } : undefined,
  );
  return params.coordinator.sendConfigSummary({
    configRevision: params.nextRevision,
    theme: params.ctx?.theme ?? "dark",
    ...(params.ctx?.themeTokens ? { themeTokens: params.ctx.themeTokens } : {}),
    locale: params.ctx?.locale ?? summary.locale,
    ...(params.ctx?.modelDisplayName ? { modelDisplayName: params.ctx.modelDisplayName } : {}),
    voiceSummary: summary.voiceSummary,
    computerUseSummary: {
      enabled: cua?.cuaEnabled ?? false,
      helperCompatible: cua?.helperCompatible ?? false,
      permissionsReady: cua?.permissionsReady ?? false,
    },
    modeCapabilities,
    ...(summary.assistantPrefs ? { assistantPrefs: summary.assistantPrefs } : {}),
  });
}

export function forwardSessionProgressToAssistant(params: {
  coordinator: ReturnType<typeof createDesktopAssistantCoordinator> | null;
  update: ProjectedSessionProgressUpdate;
  activeCuaTurnId: string | null;
  onPendingApprovalChange: (interactionId: string | null) => void;
}): boolean {
  const binding = params.coordinator?.getActiveBinding();
  if (!binding) return false;
  if (
    binding.workspaceKey !== params.update.workspaceKey ||
    binding.sessionId !== params.update.sessionId
  ) {
    return false;
  }
  params.onPendingApprovalChange(params.update.pendingApproval?.interactionId ?? null);
  return (
    params.coordinator?.projectProgress({
      ownerHostId: binding.ownerHostId,
      workspaceKey: binding.workspaceKey,
      sessionId: binding.sessionId,
      phase: params.update.phase,
      ...(params.update.stepSummary ? { stepSummary: params.update.stepSummary } : {}),
      planSummary: params.update.planSummary,
      toolSummary: params.update.toolSummary,
      replySummary: params.update.replySummary,
      ...(params.update.activeForegroundExecutionId
        ? { activeForegroundExecutionId: params.update.activeForegroundExecutionId }
        : {}),
      ...(params.activeCuaTurnId
        ? { cuaTurn: { turnId: params.activeCuaTurnId, toolCallId: "cua" } }
        : {}),
      ...(params.update.pendingApproval ? { pendingApproval: params.update.pendingApproval } : {}),
    }) ?? false
  );
}

export function forwardTakeoverToAssistant(params: {
  coordinator: ReturnType<typeof createDesktopAssistantCoordinator> | null;
  hasBridge: boolean;
  event: CuaTakeoverState;
  activeCuaTurnId: string | null;
}): boolean {
  const binding = params.coordinator?.getActiveBinding();
  if (!binding || !params.hasBridge) return false;
  if (
    binding.workspaceKey !== params.event.workspaceKey ||
    binding.sessionId !== params.event.sessionId ||
    (params.activeCuaTurnId !== null && params.activeCuaTurnId !== params.event.turnId)
  )
    return false;
  return (
    params.coordinator?.projectProgress({
      ownerHostId: binding.ownerHostId,
      workspaceKey: binding.workspaceKey,
      sessionId: binding.sessionId,
      phase: params.event.state === "released" ? "idle" : "running",
      ...(params.activeCuaTurnId
        ? {
            cuaTurn: {
              turnId: params.activeCuaTurnId,
              toolCallId: params.event.toolCallId ?? "cua",
            },
          }
        : {}),
      takeoverState: params.event,
    }) ?? false
  );
}

export function resolveOpenBindingInputs(params: {
  windowId: number;
  ownerHostId: string;
  merged: DesktopAssistantWindowContext;
  pref: {
    computerUseCapabilities?: {
      cuaEnabled: boolean;
      helperCompatible: boolean;
      permissionsReady: boolean;
      pointerContextAvailable: boolean;
    };
  };
  basenameFn: (value: string) => string;
}) {
  const workspacePath = params.merged.workspacePath!.trim();
  const workspaceIdentity = params.merged.workspaceIdentity?.trim();
  const sessionId = params.merged.sessionId?.trim() || "draft-local-session";
  const workspaceDisplayName =
    params.merged.workspaceDisplayName?.trim() || params.basenameFn(workspacePath) || workspacePath;
  const sessionDisplayName = params.merged.sessionDisplayName?.trim() || "Current session";
  const modeCapabilities = resolveModeCapabilitiesFromCua(params.pref.computerUseCapabilities);
  return {
    workspacePath,
    workspaceIdentity,
    sessionId,
    workspaceDisplayName,
    sessionDisplayName,
    bindingTarget: {
      ownerWindowId: params.windowId,
      ownerHostId: params.ownerHostId,
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      clientMode: "desktop-continuous" as const,
      sessionId,
      workspaceDisplayName,
      sessionDisplayName,
      modeCapabilities,
    },
  };
}

export function applyCuaOperationStateUpdate(params: {
  coordinator: ReturnType<typeof createDesktopAssistantCoordinator> | null;
  event: import("@lcode/shared").HostCuaOperationStateResponse;
  activeCuaTurnId: string | null;
}): { changed: boolean; activeCuaTurnId: string | null; clearTakeover: boolean } {
  const binding = params.coordinator?.getActiveBinding();
  if (!binding)
    return { changed: false, activeCuaTurnId: params.activeCuaTurnId, clearTakeover: false };
  if (params.event.active && params.event.turnId && params.event.sessionId === binding.sessionId) {
    params.coordinator?.projectProgress({
      ownerHostId: binding.ownerHostId,
      workspaceKey: binding.workspaceKey,
      sessionId: binding.sessionId,
      phase: "running",
      cuaTurn: { turnId: params.event.turnId, toolCallId: "cua" },
    });
    return { changed: true, activeCuaTurnId: params.event.turnId, clearTakeover: true };
  }
  if (!params.event.active && params.activeCuaTurnId) {
    params.coordinator?.projectProgress({
      ownerHostId: binding.ownerHostId,
      workspaceKey: binding.workspaceKey,
      sessionId: binding.sessionId,
      phase: "idle",
    });
    return { changed: true, activeCuaTurnId: null, clearTakeover: false };
  }
  return { changed: false, activeCuaTurnId: params.activeCuaTurnId, clearTakeover: false };
}

export function createAssistantBridgeCallbacks(deps: {
  getWindowContext: (windowId: number) => DesktopAssistantWindowContext | undefined;
  focusAndNavigateWindow: (
    windowId: number,
    event: import("@lcode/shared").DesktopAssistantNavigationEvent,
  ) => boolean;
  onBoundsCommitted?: DesktopAssistantHostBridgeCallbacks["onBoundsCommitted"];
  getCoordinator: () => ReturnType<typeof createDesktopAssistantCoordinator> | null;
  hasBridge: () => boolean;
  getActiveCuaTurnId: () => string | null;
  onVoiceConfigChanged: () => void;
  onTakeoverUpdated: (event: CuaTakeoverState) => void;
  onPendingApprovalChange: (id: string | null) => void;
  onSessionCreated: NonNullable<DesktopAssistantHostBridgeLike["watchSession"]>;
  emitState: () => void;
}): DesktopAssistantHostBridgeCallbacks {
  return {
    onNavigate: async ({ ownerWindowId, destination, interactionId }) => {
      const ctx = deps.getWindowContext(ownerWindowId);
      const binding = deps.getCoordinator()?.getActiveBinding();
      const sessionId =
        binding?.ownerWindowId === ownerWindowId && binding.sessionId !== "draft-local-session"
          ? binding.sessionId
          : ctx?.sessionId;
      const accepted = deps.focusAndNavigateWindow(ownerWindowId, {
        destination,
        ...(ctx?.workspacePath ? { workspacePath: ctx.workspacePath } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(interactionId ? { interactionId } : {}),
      });
      return accepted ? { accepted: true } : { accepted: false, reasonCode: "window_not_found" };
    },
    onBoundsCommitted: deps.onBoundsCommitted,
    onDictationEvent: (event) => deps.getCoordinator()?.forwardDictationEvent(event),
    onVoiceConfigChanged: deps.onVoiceConfigChanged,
    onTakeoverState: (event) => {
      if (
        !forwardTakeoverToAssistant({
          coordinator: deps.getCoordinator(),
          hasBridge: deps.hasBridge(),
          event,
          activeCuaTurnId: deps.getActiveCuaTurnId(),
        })
      )
        return;
      deps.onTakeoverUpdated(event);
      deps.emitState();
    },
    onSessionProgress: (update) => {
      if (
        forwardSessionProgressToAssistant({
          coordinator: deps.getCoordinator(),
          update,
          activeCuaTurnId: deps.getActiveCuaTurnId(),
          onPendingApprovalChange: deps.onPendingApprovalChange,
        })
      )
        deps.emitState();
    },
    onSessionCreated: (info) => {
      const coordinator = deps.getCoordinator();
      const binding = coordinator?.getActiveBinding();
      if (!binding) return false;
      const ctx = deps.getWindowContext(binding.ownerWindowId);
      // 更换工作区到换绑完成之间有异步间隙，旧草稿不能在此时覆盖新窗口上下文。
      if (
        !ctx ||
        !isLocalDesktopWorkspaceContext(ctx) ||
        shouldRebindAssistantForContextChange({ merged: ctx, activeBinding: binding }) ||
        !coordinator?.promoteDraftSession(info)
      )
        return false;
      const { workspacePath, workspaceIdentity, sessionId } = info;
      deps.onSessionCreated({ workspacePath, workspaceIdentity, sessionId });
      return true;
    },
  };
}

export async function dispatchGlobalAssistantShortcutAction(params: {
  action: "summon" | "toggleDictation" | "takeover";
  getCoordinator: () => ReturnType<typeof createDesktopAssistantCoordinator> | null;
  bridge: DesktopAssistantHostBridgeLike | null;
  activeCuaTurnId: string | null;
  activeOwnerWindowId: number | null;
  lastLocalWindowId: number | null;
  getWindowContext: (windowId: number) => DesktopAssistantWindowContext | undefined;
  openForWindow: (windowId: number) => Promise<DesktopAssistantOpenResult>;
}): Promise<boolean> {
  let coordinator = params.getCoordinator();
  if (params.action === "takeover") {
    const binding = coordinator?.getActiveBinding();
    if (!binding || !params.bridge || !params.activeCuaTurnId) return false;
    coordinator?.sendShortcutAction("takeover");
    const ctx = params.getWindowContext(binding.ownerWindowId);
    if (ctx?.workspacePath) {
      await params.bridge.hostPort
        .takeOverComputerUse({
          ownerHostId: binding.ownerHostId,
          workspacePath: ctx.workspacePath,
          workspaceIdentity: ctx.workspaceIdentity,
          sessionId: binding.sessionId,
          expectedTurnId: params.activeCuaTurnId,
          clientId: `desktop-assistant-shortcut-${binding.bindingId}`,
        })
        .catch(() => undefined);
    }
    return true;
  }
  if (!coordinator?.getActiveAssistantPid()) {
    const windowId = params.activeOwnerWindowId ?? params.lastLocalWindowId;
    if (windowId === null) return false;
    const opened = await params.openForWindow(windowId);
    if (!opened.ok || !opened.snapshot) return false;
    // 首次快捷键启动前尚无协调器，握手后必须重新取值，并避免把按键发到后来切换的绑定。
    coordinator = params.getCoordinator();
    const binding = coordinator?.getActiveBinding();
    if (
      !binding ||
      binding.ownerWindowId !== windowId ||
      binding.bindingId !== opened.snapshot.bindingId ||
      binding.bindingGeneration !== opened.snapshot.bindingGeneration
    )
      return false;
  }
  return (
    coordinator?.sendShortcutAction(
      params.action,
      params.action === "toggleDictation" ? "clickToToggle" : undefined,
    ) ?? false
  );
}

/**
 * 禁用或关闭助手前：若当前绑定仍持有活跃的计算机操作，先通过原身份请求接管再停进程，
 * 保证主会话、普通能力与已下载语音模型完全不受影响。
 */
export async function stopActiveAssistantWithTakeover(params: {
  coordinator: ReturnType<typeof createDesktopAssistantCoordinator> | null;
  bridge: DesktopAssistantHostBridgeLike | null;
  activeCuaTurnId: string | null;
  getWindowContext: (windowId: number) => DesktopAssistantWindowContext | undefined;
}): Promise<void> {
  const binding = params.coordinator?.getActiveBinding();
  if (binding && params.bridge && params.activeCuaTurnId) {
    const ctx = params.getWindowContext(binding.ownerWindowId);
    if (ctx?.workspacePath) {
      await params.bridge.hostPort
        .takeOverComputerUse({
          ownerHostId: binding.ownerHostId,
          workspacePath: ctx.workspacePath,
          workspaceIdentity: ctx.workspaceIdentity,
          sessionId: binding.sessionId,
          expectedTurnId: params.activeCuaTurnId,
          clientId: `desktop-assistant-disable-${binding.bindingId}`,
        })
        .catch(() => undefined);
    }
  }
  if (params.coordinator) {
    await params.coordinator.stopProcess("owner_closed");
  }
}

export async function pushAssistantConfigSummarySafely(params: {
  bridge: DesktopAssistantHostBridgeLike | null;
  coordinator: ReturnType<typeof createDesktopAssistantCoordinator> | null;
  ctx?: DesktopAssistantWindowContext;
  nextRevision: number;
  now: () => number;
  recordDiagnostic: (entry: {
    timestamp: number;
    category: "bridge";
    code: "config_summary_refresh_failed";
  }) => void;
}): Promise<void> {
  if (!params.bridge || !params.coordinator) return;
  try {
    await pushAssistantConfigSummary({
      bridge: params.bridge,
      coordinator: params.coordinator,
      ctx: params.ctx,
      nextRevision: params.nextRevision,
    });
  } catch (_summaryError) {
    // 刷新摘要失败不中断正在进行的绑定，记为结构化诊断即可。
    void _summaryError;
    params.recordDiagnostic({
      timestamp: params.now(),
      category: "bridge",
      code: "config_summary_refresh_failed",
    });
  }
}

export function shouldRebindAssistantForContextChange(params: {
  merged: DesktopAssistantWindowContext;
  previous?: DesktopAssistantWindowContext;
  activeBinding: { workspaceKey: string; sessionId: string } | null | undefined;
}): boolean {
  if (!params.activeBinding || !params.merged.workspacePath?.trim()) return false;
  const workspaceKey =
    params.merged.workspaceIdentity?.trim() || params.merged.workspacePath.trim();
  const incomingSession = params.merged.sessionId?.trim();
  if (workspaceKey !== params.activeBinding.workspaceKey) return true;
  // 只有主窗口从已选会话切到空草稿，才需要放弃当前会话；助手刚转正的草稿不改变主窗口选中项。
  return incomingSession
    ? incomingSession !== params.activeBinding.sessionId
    : Boolean(params.previous?.sessionId?.trim());
}
