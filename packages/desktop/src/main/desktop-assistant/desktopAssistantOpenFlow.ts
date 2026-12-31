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
  ensureStandaloneAssistantWorkspaceDir,
  mergeDesktopAssistantWindowContext,
  STANDALONE_ASSISTANT_WORKSPACE_NAME,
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
  env?: NodeJS.ProcessEnv;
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

  // 独立桌面助手始终运行在专属本地目录 ~/.lcode/desktop-assistant，不绑定主窗口任何项目或会话，
  // 即使主窗口位于远端 SSH 工作区或未打开项目也可随时唤起。
  const standaloneWorkspacePath = await ensureStandaloneAssistantWorkspaceDir(params.env);

  let probe = params.getProbe();
  const probeStatus =
    probe.status.state === "ready" && probe.binaryPath
      ? probe.status
      : await params.checkComponent();
  probe = params.getProbe();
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
    const pref = await bridge.readVoiceSummary({
      workspacePath: standaloneWorkspacePath,
    });
    if (!pref.assistantEnabled) {
      params.setStatus("stopped");
      params.emitState();
      return failOpen("disabled", "Desktop assistant is disabled in Settings");
    }
    params.p3.setCuaCapabilities(pref.computerUseCapabilities);
    const launchBounds = params.p3.resolveLaunchBounds(pref.assistantPlacement, pref.bounds);
    const existingBinding = coordinator.getActiveBinding();
    const standaloneSessionId =
      existingBinding &&
      existingBinding.workspaceKey === standaloneWorkspacePath &&
      coordinator.getActiveAssistantPid()
        ? existingBinding.sessionId
        : "draft-local-session";
    const resolved = resolveOpenBindingInputs({
      windowId: params.windowId,
      ownerHostId: bridge.ownerHostId,
      merged: {
        ...merged,
        workspacePath: standaloneWorkspacePath,
        workspaceIdentity: undefined,
        remoteSessionId: undefined,
        workspaceDisplayName: STANDALONE_ASSISTANT_WORKSPACE_NAME,
        sessionId: standaloneSessionId,
        sessionDisplayName: pref.locale === "en-US" ? "Standalone session" : "独立会话",
      },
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
    if (coordinator.getActiveBinding()?.bindingId !== result.bindingId)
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
