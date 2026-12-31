import { basename } from "node:path";
import type {
  DesktopAssistantComponentStatus,
  DesktopAssistantDiagnosticEntry,
  DesktopAssistantOpenRequest,
  DesktopAssistantOpenResult,
  DesktopAssistantRuntimeSnapshot,
  DesktopAssistantWindowContext,
} from "@lcode/shared";
import type { createDesktopAssistantCoordinator } from "./desktopAssistantCoordinator.js";
import { resolveOpenBindingInputs } from "./desktopAssistantMainControllerActions.js";
import {
  buildAssistantWindowExtraArgs,
  isLocalDesktopWorkspaceContext,
  mergeDesktopAssistantWindowContext,
  type DesktopAssistantHostBridgeLike,
} from "./desktopAssistantMainControllerHelpers.js";
import type { createDesktopAssistantP3Support } from "./desktopAssistantMainControllerP3.js";

/**
 * 执行本地窗口桌面助手的打开/绑定/边界恢复与配置推送流程。
 */
export async function executeDesktopAssistantOpenFlow(params: {
  windowId: number;
  request: DesktopAssistantOpenRequest;
  platform: NodeJS.Platform;
  now: () => number;
  logger: { warn: (...args: unknown[]) => void };
  windowContexts: Map<number, DesktopAssistantWindowContext>;
  getProbe: () => { status: DesktopAssistantComponentStatus; binaryPath: string | null };
  checkComponent: () => Promise<DesktopAssistantComponentStatus>;
  ensureBridgeAndCoordinator: (
    windowId: number,
    binaryPath: string,
  ) => Promise<{
    bridge: DesktopAssistantHostBridgeLike;
    coordinator: ReturnType<typeof createDesktopAssistantCoordinator>;
  }>;
  p3: ReturnType<typeof createDesktopAssistantP3Support>;
  recordDiagnostic: (entry: DesktopAssistantDiagnosticEntry) => void;
  setStatus: (status: DesktopAssistantRuntimeSnapshot["status"]) => void;
  onOpened: (info: {
    windowId: number;
    workspaceDisplayName: string;
    sessionDisplayName: string;
  }) => void;
  pushConfigSummary: () => Promise<void>;
  emitState: () => void;
  buildSnapshot: () => DesktopAssistantRuntimeSnapshot;
}): Promise<DesktopAssistantOpenResult> {
  const failOpen = (
    errorCode: DesktopAssistantOpenResult["errorCode"],
    errorMessage?: string,
  ): DesktopAssistantOpenResult => ({
    ok: false,
    errorCode,
    ...(errorMessage ? { errorMessage } : {}),
    snapshot: params.buildSnapshot(),
  });

  const merged = mergeDesktopAssistantWindowContext(
    params.windowContexts.get(params.windowId),
    params.request,
  );
  params.windowContexts.set(params.windowId, merged);

  if (!isLocalDesktopWorkspaceContext(merged)) {
    return failOpen("local_only", "Desktop assistant only supports local desktop workspaces");
  }
  // 启动探测与握手都可能跨过切换工作区/会话的时刻。只允许最初的本地目标完成绑定。
  const stillSelected = () => {
    const selected = params.windowContexts.get(params.windowId);
    return Boolean(
      selected &&
      isLocalDesktopWorkspaceContext(selected) &&
      (selected.workspaceIdentity?.trim() || selected.workspacePath) ===
        (merged.workspaceIdentity?.trim() || merged.workspacePath) &&
      (selected.sessionId?.trim() || "") === (merged.sessionId?.trim() || ""),
    );
  };

  let probe = params.getProbe();
  const probeStatus =
    probe.status.state === "ready" && probe.binaryPath
      ? probe.status
      : await params.checkComponent();
  probe = params.getProbe();
  if (!stillSelected()) return failOpen("host_unavailable");
  if (probeStatus.state !== "ready" || !probe.binaryPath) {
    return failOpen(
      probeStatus.state === "incompatible" ? "component_incompatible" : "component_missing",
      probeStatus.errorMessage,
    );
  }

  const startedAt = params.now();
  params.setStatus("starting");
  params.emitState();
  try {
    const { bridge, coordinator } = await params.ensureBridgeAndCoordinator(
      params.windowId,
      probe.binaryPath,
    );
    const workspacePath = merged.workspacePath!.trim();
    const workspaceIdentity = merged.workspaceIdentity?.trim();
    const pref = await bridge.readVoiceSummary({
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
    });
    if (!stillSelected()) return failOpen("host_unavailable");
    if (!pref.assistantEnabled) {
      params.setStatus("stopped");
      params.emitState();
      return failOpen("disabled", "Desktop assistant is disabled in Settings");
    }
    params.p3.setCuaCapabilities(pref.computerUseCapabilities);
    const launchBounds = params.p3.resolveLaunchBounds(pref.assistantPlacement, pref.bounds);
    const resolved = resolveOpenBindingInputs({
      windowId: params.windowId,
      ownerHostId: bridge.ownerHostId,
      merged,
      pref,
      basenameFn: basename,
    });
    const extraArgs = buildAssistantWindowExtraArgs({
      platform: params.platform,
      headless: params.request.headless,
      placement: pref.assistantPlacement,
      alwaysOnTop: pref.alwaysOnTop,
      progressDetail: pref.progressDetail,
      ...(launchBounds.bounds ? { bounds: launchBounds.bounds } : {}),
    });
    const result = await coordinator.bindAndEnsureStarted(resolved.bindingTarget, { extraArgs });
    if (coordinator.getActiveBinding()?.bindingId !== result.bindingId)
      return failOpen("host_unavailable");
    if (!stillSelected()) {
      coordinator.onOwnerContextChanged(params.windowId);
      return failOpen("host_unavailable");
    }
    const launchMs = Math.max(0, params.now() - startedAt);
    params.p3.recordLaunchLatency(result.reusedProcess, launchMs);
    if (launchBounds.recovered && launchBounds.bounds) {
      coordinator.sendBoundsUpdated(
        launchBounds.bounds.x,
        launchBounds.bounds.y,
        "display_removed",
      );
      await bridge.persistAssistantBounds?.(launchBounds.bounds).catch(() => undefined);
    }
    params.onOpened({
      windowId: params.windowId,
      workspaceDisplayName: resolved.workspaceDisplayName,
      sessionDisplayName: resolved.sessionDisplayName,
    });
    params.setStatus("running");
    bridge.watchSession?.({
      workspacePath: resolved.workspacePath,
      ...(resolved.workspaceIdentity ? { workspaceIdentity: resolved.workspaceIdentity } : {}),
      sessionId: resolved.sessionId,
    });
    await params.pushConfigSummary();
    if (!stillSelected() || coordinator.getActiveBinding()?.bindingId !== result.bindingId)
      return failOpen("host_unavailable");
    params.recordDiagnostic({
      timestamp: params.now(),
      category: "launch",
      code: result.reusedProcess ? "assistant_reused" : "assistant_started",
      durationMs: launchMs,
      version: probeStatus.version ?? undefined,
    });
    params.emitState();
    return { ok: true, reused: result.reusedProcess, snapshot: params.buildSnapshot() };
  } catch (error) {
    params.setStatus("error");
    const message = error instanceof Error ? error.message : String(error);
    params.recordDiagnostic({
      timestamp: params.now(),
      category: "launch",
      code: "launch_failed",
      durationMs: Math.max(0, params.now() - startedAt),
    });
    params.logger.warn("[desktop-assistant] launch failed:", message);
    params.emitState();
    return failOpen("launch_failed", message);
  }
}
