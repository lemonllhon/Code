import type { MessagePortMain } from "electron";
import type {
  AssistantApprovalDecision,
  DesktopAssistantMode,
  DesktopAssistantModeCapabilities,
  DesktopAssistantNavDestination,
  DesktopAssistantSelectedModel,
  DesktopAssistantTargetScope,
  HostToAssistantMessage,
} from "@lcode/shared/desktop-assistant";
import type { CuaTakeoverState } from "@lcode/shared/lcode-protocol-v4";
import type { DesktopAssistantDictationPort } from "./desktopAssistantDictationRelay.js";
import type { DesktopAssistantDictationForwardEvent } from "./desktopAssistantHostBridgeHelpers.js";
import type {
  AssistantBridgeTransport,
  SpawnAssistantBridgeOptions,
} from "./desktopAssistantProcessTransport.js";
import type { ProjectedSessionProgressUpdate } from "./desktopAssistantSessionProjection.js";
import type { createLocalAudioCaptureLease } from "./localAudioCaptureLease.js";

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

export interface DesktopAssistantHostPort extends DesktopAssistantDictationPort {
  submitText(params: {
    ownerHostId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId: string;
    bindingId: string;
    bindingGeneration: number;
    requestId: string;
    text: string;
    mode: DesktopAssistantMode;
    targetRefId?: string;
    autoResolveTarget?: boolean;
    pointerRequested?: boolean;
    modeCapabilities?: DesktopAssistantModeCapabilities;
    /** 仅 Main 内使用，读取当前绑定的 CUA 轮次，不从小窗或请求正文接收。 */
    readCuaTurn?: () => string | undefined;
    isBindingCurrent?: () => boolean;
  }): Promise<{
    status: "accepted" | "duplicate" | "rejected" | "unknown";
    commandId?: string;
    reasonCode?: string;
  }>;
  requestTargetPreview?(params: {
    ownerHostId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    bindingId: string;
    bindingGeneration: number;
    mode: "look" | "act";
    scope?: DesktopAssistantTargetScope;
    selectedWindow?: { pid: number; windowId: number };
  }): Promise<
    Omit<
      Extract<HostToAssistantMessage, { type: "host.targetPreview" }>,
      "type" | "requestId" | "bindingId" | "bindingGeneration"
    >
  >;
  cancelSubmission?(params: {
    bindingId: string;
    bindingGeneration: number;
    expectedSubmitRequestId: string;
  }): Promise<{ status: "accepted" | "rejected" | "stale" | "unconfirmed"; reasonCode?: string }>;
  stopExecution(params: {
    ownerHostId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId: string;
    expectedForegroundExecutionId: string;
  }): Promise<{ status: "accepted" | "rejected" | "stale"; reasonCode?: string }>;
  takeOverComputerUse(params: {
    ownerHostId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId: string;
    expectedTurnId: string;
    clientId: string;
  }): Promise<{ status: "accepted" | "unconfirmed" | "stale" | "rejected"; reasonCode?: string }>;
  resolveApproval?(params: {
    ownerHostId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId: string;
    interactionId: string;
    decision: AssistantApprovalDecision;
    optionId?: string;
  }): Promise<{ status: "accepted" | "duplicate" | "rejected" | "stale"; reasonCode?: string }>;
  navigate(params: {
    ownerWindowId: number;
    destination: DesktopAssistantNavDestination;
  }): Promise<{ accepted: boolean; reasonCode?: string }>;
  resetSession?(params: {
    ownerHostId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId: string;
    bindingId: string;
    bindingGeneration: number;
  }): Promise<{ status: "accepted" | "rejected"; reasonCode?: string }>;
  selectModel?(params: {
    selection: DesktopAssistantSelectedModel | null;
  }): Promise<{ status: "accepted" | "rejected"; reasonCode?: string }>;
  commitWindowBounds?(params: {
    ownerWindowId: number;
    x: number;
    y: number;
    width: number;
    height: number;
  }): Promise<void>;
}
