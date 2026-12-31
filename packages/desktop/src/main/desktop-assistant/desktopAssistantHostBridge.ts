import { randomUUID } from "node:crypto";
import type { MessagePortMain } from "electron";
import { ChannelClient, MessagePortProtocol, ProxyChannel, type IDisposable } from "@lcode/rpc";
import {
  ICuaPermissionService,
  ILCodeAgentService,
  IModelSelectionService,
  ISettingService,
  IVoiceInputService,
  type CuaAssistantCapabilities,
} from "@lcode/services";
import {
  resolveDesktopAssistantSettings,
  type DesktopAssistantWindowBounds,
  type ModelSelection,
} from "@lcode/shared";
import type {
  DesktopAssistantModelOption,
  DesktopAssistantNavDestination,
  DesktopAssistantPrefsSummary,
  DesktopAssistantSelectedModel,
  HostToAssistantMessage,
} from "@lcode/shared/desktop-assistant";
import type { CuaTakeoverState } from "@lcode/shared/lcode-protocol-v4";
import { createDesktopAssistantDictationPort } from "./desktopAssistantDictationPort.js";
import {
  ensureBridgeAgentV4Handshake,
  resolveBridgeApprovalViaV4,
  summarizeVoiceAvailability,
  wrapMainElectronPort,
  type DesktopAssistantDictationForwardEvent,
  type DesktopAssistantVoiceConfigSummary,
} from "./desktopAssistantHostBridgeHelpers.js";
import type { DesktopAssistantHostPort } from "./desktopAssistantMessageRouter.js";
import {
  readAssistantModelCatalogSummary,
  selectAssistantModelOnHost,
} from "./desktopAssistantModelCatalog.js";
import {
  dispatchAssistantModeSubmission,
  handleAssistantTargetPreviewRequest,
} from "./desktopAssistantModeSubmission.js";
import {
  createDesktopAssistantSessionProjection,
  type ProjectedSessionProgressUpdate,
} from "./desktopAssistantSessionProjection.js";
import { createDesktopAssistantTargetPreviewStore } from "./desktopAssistantTargetPreviewStore.js";

export {
  resolveModeCapabilitiesFromCua,
  summarizeVoiceAvailability,
  type DesktopAssistantDictationForwardEvent,
  type DesktopAssistantVoiceConfigSummary,
} from "./desktopAssistantHostBridgeHelpers.js";

export interface LocalHostAttachmentHandle {
  ownerHostId: string;
  port: MessagePortMain;
  detach: () => void;
}

export interface DesktopAssistantHostBridgeCallbacks {
  onNavigate(params: {
    ownerWindowId: number;
    destination: DesktopAssistantNavDestination;
    interactionId?: string;
  }): Promise<{ accepted: boolean; reasonCode?: string }>;
  onBoundsCommitted?: (params: {
    ownerWindowId: number;
    x: number;
    y: number;
    width: number;
    height: number;
  }) => Promise<void>;
  onDictationEvent?: (event: DesktopAssistantDictationForwardEvent) => void;
  onVoiceConfigChanged?: () => void;
  onTakeoverState?: (state: CuaTakeoverState) => void;
  onSessionProgress?: (update: ProjectedSessionProgressUpdate) => void;
  onSessionCreated?: (info: {
    bindingId: string;
    bindingGeneration: number;
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId: string;
  }) => boolean;
  onResetSession?: (info: { bindingId: string; bindingGeneration: number }) => void;
  onModelSelectionChanged?: () => void;
}

const DEFAULT_UNAVAILABLE_CUA: CuaAssistantCapabilities = {
  cuaEnabled: false,
  helperCompatible: false,
  permissionsReady: false,
  pointerContextAvailable: false,
};

/**
 * 将 Desktop Main 侧单个本地窗口的已有 Local Host attachment 适配为
 * `DesktopAssistantHostPort`（复用原 IVoiceInputService / ILCodeAgentService / ISettingService / ICuaPermissionService）。
 */
export function createDesktopAssistantHostBridge(params: {
  attachment: LocalHostAttachmentHandle;
  callbacks: DesktopAssistantHostBridgeCallbacks;
}) {
  const wrappedPort = wrapMainElectronPort(params.attachment.port);
  const protocol = new MessagePortProtocol(wrappedPort);
  const client = new ChannelClient(protocol);
  wrappedPort.start();

  const voiceService = ProxyChannel.toService<IVoiceInputService>(
    client.getChannel(IVoiceInputService.channelName),
  );
  const agentService = ProxyChannel.toService<ILCodeAgentService>(
    client.getChannel(ILCodeAgentService.channelName),
  );
  const settingService = ProxyChannel.toService<ISettingService>(
    client.getChannel(ISettingService.channelName),
  );
  const cuaPermissionService = ProxyChannel.toService<ICuaPermissionService>(
    client.getChannel(ICuaPermissionService.channelName),
  );
  const modelSelectionService = ProxyChannel.toService<IModelSelectionService>(
    client.getChannel(IModelSelectionService.channelName),
  );

  const targetStore = createDesktopAssistantTargetPreviewStore();
  const assistantClientId = `desktop-assistant-${randomUUID()}`;
  let v4HandshakePromise: Promise<void> | null = null;
  let lastLocale: "zh-CN" | "en-US" = "zh-CN";
  let activeModelSelection: ModelSelection | undefined;

  // 原因：Local Host 对 terminal-client attachment 强制要求 helloConversationV4 -> initializeConversationV4，
  // 并将所有后续命令的 envelope.clientId 与握手绑定的 clientId 严格比对。
  function ensureAgentV4Handshake(): Promise<void> {
    if (v4HandshakePromise) return v4HandshakePromise;
    const pending = ensureBridgeAgentV4Handshake({ agentService, clientId: assistantClientId });
    v4HandshakePromise = pending;
    void pending.catch(() => {
      if (v4HandshakePromise === pending) v4HandshakePromise = null;
    });
    return pending;
  }

  const sessionProjection = createDesktopAssistantSessionProjection({
    agentService,
    ensureReady: ensureAgentV4Handshake,
    onUpdate: (update) => {
      if (!disposed) params.callbacks.onSessionProgress?.(update);
    },
  });

  const subscriptions: IDisposable[] = [];
  let disposed = false;
  // 普通提交与停止/接管不在同一队列。先让正在等窗口、握手或建会话的旧指令失效，
  // 避免用户停下后，迟到的查询结果又启动一轮。已提交的命令仍由原会话负责取消。
  let submissionGeneration = 0;
  const dictation = createDesktopAssistantDictationPort(
    voiceService,
    params.callbacks.onDictationEvent,
  );

  subscriptions.push(
    voiceService.onDidChangeVoice(() => {
      if (!disposed) params.callbacks.onVoiceConfigChanged?.();
    }),
    modelSelectionService.onDidChange(() => {
      if (!disposed) params.callbacks.onVoiceConfigChanged?.();
    }),
  );
  subscriptions.push(dictation);
  if (typeof agentService.onDynamicCuaTakeoverState === "function") {
    subscriptions.push(
      agentService.onDynamicCuaTakeoverState()((state) => {
        if (!disposed) params.callbacks.onTakeoverState?.(state);
      }),
    );
  }

  async function readVoiceSummary(scope?: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<{
    locale: "zh-CN" | "en-US";
    voiceSummary: DesktopAssistantVoiceConfigSummary;
    computerUseCapabilities: CuaAssistantCapabilities;
    assistantPlacement: "top" | "bottom" | "floating";
    alwaysOnTop: boolean;
    progressDetail: "compact" | "detailed";
    assistantEnabled: boolean;
    assistantPrefs: DesktopAssistantPrefsSummary;
    modelSelection?: ModelSelection;
    modelDisplayName?: string;
    defaultModelDisplayName?: string;
    selectedModel?: DesktopAssistantSelectedModel;
    modelOptions?: DesktopAssistantModelOption[];
    bounds?: DesktopAssistantWindowBounds;
  }> {
    const [settings, voiceSnapshot, computerUseCapabilities] = await Promise.all([
      settingService.get(),
      voiceService.getSnapshot().catch(() => ({
        schemaVersion: 1 as const, revision: 0, channels: [], localModels: [], isServerLocal: true,
      })),
      scope?.workspacePath && typeof cuaPermissionService.probeAssistantCapabilities === "function"
        ? cuaPermissionService
            .probeAssistantCapabilities(scope.workspacePath, scope.workspaceIdentity)
            .catch(() => ({ ...DEFAULT_UNAVAILABLE_CUA, reason: "probe_failed" }))
        : Promise.resolve({ ...DEFAULT_UNAVAILABLE_CUA }),
    ]);
    const voiceSummary = summarizeVoiceAvailability({
      voiceInputEnabled: settings.voiceInputEnabled === true,
      channels: voiceSnapshot.channels,
      localModels: voiceSnapshot.localModels,
    });
    const pref = resolveDesktopAssistantSettings(settings.desktopAssistant);
    lastLocale = settings.locale === "en-US" ? "en-US" : "zh-CN";
    activeModelSelection = pref.modelSelection ?? undefined;
    const modelCatalog = await readAssistantModelCatalogSummary(
      modelSelectionService,
      activeModelSelection,
    );
    return {
      locale: lastLocale,
      voiceSummary,
      computerUseCapabilities,
      assistantPlacement: pref.placement,
      alwaysOnTop: pref.alwaysOnTop,
      progressDetail: pref.progressDetail,
      assistantEnabled: pref.enabled,
      assistantPrefs: {
        voiceAutoSubmit: pref.voiceAutoSubmit,
        smoothActionMode: pref.smoothActionMode,
        vadSilenceAutoStop: pref.vadSilenceAutoStop,
        overlayEnabled: pref.overlayEnabled,
      },
      ...(activeModelSelection ? { modelSelection: activeModelSelection } : {}),
      ...modelCatalog,
      ...(pref.bounds ? { bounds: pref.bounds } : {}),
    };
  }

  async function persistAssistantBounds(bounds: DesktopAssistantWindowBounds): Promise<void> {
    const current = await settingService.get();
    const pref = resolveDesktopAssistantSettings(current.desktopAssistant);
    await settingService.update({
      desktopAssistant: {
        ...pref,
        placement: current.desktopAssistant?.placement ?? "floating",
        bounds,
      },
    });
  }

  const hostPort: DesktopAssistantHostPort = {
    async requestTargetPreview(input) {
      return handleAssistantTargetPreviewRequest({
        cuaPermissionService, targetStore, locale: lastLocale,
        workspacePath: input.workspacePath, workspaceIdentity: input.workspaceIdentity,
        bindingId: input.bindingId, bindingGeneration: input.bindingGeneration,
        mode: input.mode, requestedScope: input.scope, selectedWindow: input.selectedWindow,
      });
    },
    async submitText(input) {
      const generation = submissionGeneration;
      return dispatchAssistantModeSubmission({
        agentService, cuaPermissionService, targetStore,
        workspacePath: input.workspacePath, workspaceIdentity: input.workspaceIdentity,
        sessionId: input.sessionId, bindingId: input.bindingId, bindingGeneration: input.bindingGeneration,
        requestId: input.requestId, clientId: assistantClientId, ensureReady: ensureAgentV4Handshake,
        isCurrent: () => !disposed && generation === submissionGeneration,
        onSessionCreated: (sessionId) =>
          !disposed &&
          (params.callbacks.onSessionCreated?.({
            bindingId: input.bindingId, bindingGeneration: input.bindingGeneration,
            workspacePath: input.workspacePath,
            ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
            sessionId,
          }) ?? false),
        text: input.text, mode: input.mode, targetRefId: input.targetRefId,
        autoResolveTarget: input.autoResolveTarget, pointerRequested: input.pointerRequested,
        modeCapabilities: input.modeCapabilities, sessionRunning: sessionProjection.isRunning(),
        ...(activeModelSelection ? { modelSelection: activeModelSelection } : {}),
      });
    },
    async resetSession(input) {
      submissionGeneration++;
      targetStore.invalidateBinding();
      sessionProjection.stop();
      params.callbacks.onResetSession?.({ bindingId: input.bindingId, bindingGeneration: input.bindingGeneration });
      return { status: "accepted" };
    },
    async selectModel(input) {
      const res = await selectAssistantModelOnHost({
        settingService,
        modelSelectionService,
        selection: input.selection,
      });
      if (res.status === "accepted") {
        activeModelSelection = res.modelSelection;
        params.callbacks.onModelSelectionChanged?.();
      }
      return res;
    },
    async resolveApproval(input) {
      return resolveBridgeApprovalViaV4({
        agentService, clientId: assistantClientId, ensureReady: ensureAgentV4Handshake,
        getPendingApproval: () => (disposed ? undefined : sessionProjection.getPendingApproval(input)),
        workspacePath: input.workspacePath, workspaceIdentity: input.workspaceIdentity,
        sessionId: input.sessionId, interactionId: input.interactionId,
        decision: input.decision, optionId: input.optionId,
      });
    },
    async navigate(input) {
      const pending = input.destination === "approval" ? sessionProjection.getPendingApproval() : undefined;
      return params.callbacks.onNavigate({ ...input, ...(pending ? { interactionId: pending.interactionId } : {}) });
    },
    async commitWindowBounds(input) {
      await params.callbacks.onBoundsCommitted?.(input);
    },
    async stopExecution(input) {
      submissionGeneration++;
      await ensureAgentV4Handshake();
      const ack = await agentService.sendConversationCommandV4({
        workspacePath: input.workspacePath,
        ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
        clientMode: "desktop-continuous",
        envelope: {
          commandId: randomUUID(), clientId: assistantClientId, sessionId: input.sessionId,
          type: "stop", payload: { expectedForegroundExecutionId: input.expectedForegroundExecutionId },
          issuedAt: Date.now(),
        },
      });
      return ack.status === "accepted" || ack.status === "duplicate"
        ? { status: "accepted" }
        : { status: "rejected", reasonCode: ack.reasonCode };
    },
    async takeOverComputerUse(input) {
      submissionGeneration++;
      await ensureAgentV4Handshake();
      const ack = await agentService.sendConversationCommandV4({
        workspacePath: input.workspacePath,
        ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
        clientMode: "desktop-continuous",
        envelope: {
          commandId: randomUUID(), clientId: assistantClientId, sessionId: input.sessionId,
          type: "takeOverComputerUse", payload: { expectedTurnId: input.expectedTurnId },
          issuedAt: Date.now(),
        },
      });
      if (ack.status === "accepted" || ack.status === "duplicate") return { status: "accepted" };
      if (ack.reasonCode === "fault.command.cuaStaleTurn") return { status: "stale", reasonCode: ack.reasonCode };
      return { status: "unconfirmed", reasonCode: ack.reasonCode ?? "fault.command.cuaReleaseUnconfirmed" };
    },
    ...dictation.port,
  };

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    sessionProjection.stop();
    targetStore.invalidateBinding();
    for (const sub of subscriptions) sub.dispose();
    subscriptions.length = 0;
    client.dispose();
    params.attachment.detach();
  }

  return {
    ownerHostId: params.attachment.ownerHostId,
    hostPort,
    readVoiceSummary,
    persistAssistantBounds,
    watchSession: (target: {
      workspacePath: string;
      workspaceIdentity?: string;
      sessionId: string;
    }) => {
      submissionGeneration++;
      targetStore.invalidateBinding();
      void sessionProjection.watch(target);
    },
    stopWatchingSession: () => {
      submissionGeneration++;
      targetStore.invalidateBinding();
      sessionProjection.stop();
    },
    dispose,
  };
}

export type DesktopAssistantConfigSummaryPayload = Omit<
  Extract<HostToAssistantMessage, { type: "host.configSummary" }>,
  "type" | "bindingId" | "bindingGeneration"
>;
