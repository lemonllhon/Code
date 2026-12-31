import {
  DESKTOP_ASSISTANT_BRIDGE_PROTOCOL,
  DESKTOP_ASSISTANT_BRIDGE_VERSION,
  isPriorityAssistantControlMessage,
  type AssistantApprovalDecision,
  type AssistantToHostMessage,
  type DesktopAssistantBridgeErrorCode,
  type DesktopAssistantMode,
  type DesktopAssistantModeCapabilities,
  type DesktopAssistantNavDestination,
  type DesktopAssistantSelectedModel,
  type DesktopAssistantTargetScope,
  type HostToAssistantMessage,
} from "@lcode/shared/desktop-assistant";
import type {
  DesktopAssistantDictationPort,
  createDesktopAssistantDictationRelay,
} from "./desktopAssistantDictationRelay.js";
import { handlePriorityAssistantControl } from "./desktopAssistantPriorityControls.js";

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

export interface ActiveBindingState {
  bindingId: string;
  bindingGeneration: number;
  ownerWindowId: number;
  ownerHostId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceKey: string;
  sessionId: string;
  workspaceDisplayName: string;
  sessionDisplayName: string;
  modeCapabilities: DesktopAssistantModeCapabilities;
  hostAlive: boolean;
  activeCuaTurn?: { turnId: string; toolCallId: string };
  latestProgress?: Extract<HostToAssistantMessage, { type: "host.progress" }>;
  progressSeq: number;
  seenRequests: Map<string, HostToAssistantMessage>;
}

export interface AssistantRouterContext {
  hostPort: DesktopAssistantHostPort;
  dictation: ReturnType<typeof createDesktopAssistantDictationRelay>;
  getBinding(): ActiveBindingState | null;
  getExpectedNonce(): string | null;
  isHandshakeComplete(): boolean;
  markHandshakeComplete(assistantVersion: string): void;
  matchesActiveBinding(bindingId: string, generation: number): boolean;
  send(message: HostToAssistantMessage): void;
  sendError(code: DesktopAssistantBridgeErrorCode, message: string, requestId?: string): void;
}

/**
 * 桌面助手桥接协议路由器：隔离握手门禁、控制优先车道与普通提交/听写车道。
 */
export function createDesktopAssistantMessageRouter(ctx: AssistantRouterContext) {
  async function handleSubmit(
    current: ActiveBindingState,
    msg: Extract<AssistantToHostMessage, { type: "assistant.submit" }>,
  ): Promise<void> {
    if (current.seenRequests.has(msg.requestId)) {
      ctx.send({
        type: "host.submitAck",
        requestId: msg.requestId,
        bindingId: msg.bindingId,
        bindingGeneration: msg.bindingGeneration,
        status: "duplicate",
      });
      return;
    }
    const modeAllowed =
      msg.mode === "auto" ? current.modeCapabilities.ask : current.modeCapabilities[msg.mode];
    if (!modeAllowed) {
      const rejected: HostToAssistantMessage = {
        type: "host.submitAck",
        requestId: msg.requestId,
        bindingId: msg.bindingId,
        bindingGeneration: msg.bindingGeneration,
        status: "rejected",
        reasonCode: "mode_not_allowed",
      };
      current.seenRequests.set(msg.requestId, rejected);
      ctx.send(rejected);
      return;
    }
    if (
      (msg.mode === "look" || msg.mode === "act") &&
      !msg.targetRef?.refId &&
      !msg.autoResolveTarget
    ) {
      const rejected: HostToAssistantMessage = {
        type: "host.submitAck",
        requestId: msg.requestId,
        bindingId: msg.bindingId,
        bindingGeneration: msg.bindingGeneration,
        status: "rejected",
        reasonCode: "target_required",
      };
      current.seenRequests.set(msg.requestId, rejected);
      ctx.send(rejected);
      return;
    }
    current.seenRequests.set(msg.requestId, {
      type: "host.submitAck",
      requestId: msg.requestId,
      bindingId: msg.bindingId,
      bindingGeneration: msg.bindingGeneration,
      status: "unknown",
    });
    const res = await ctx.hostPort
      .submitText({
        ownerHostId: current.ownerHostId,
        workspacePath: current.workspacePath,
        workspaceIdentity: current.workspaceIdentity,
        sessionId: current.sessionId,
        bindingId: msg.bindingId,
        bindingGeneration: msg.bindingGeneration,
        requestId: msg.requestId,
        text: msg.text,
        mode: msg.mode,
        targetRefId: msg.targetRef?.refId,
        autoResolveTarget: msg.autoResolveTarget,
        pointerRequested: msg.pointerRequested,
        modeCapabilities: current.modeCapabilities,
      })
      .catch(() => ({
        status: "unknown" as const,
        commandId: undefined as string | undefined,
        reasonCode: "host_disconnected",
      }));
    const ack: HostToAssistantMessage = {
      type: "host.submitAck",
      requestId: msg.requestId,
      bindingId: msg.bindingId,
      bindingGeneration: msg.bindingGeneration,
      status: res.status,
      ...(res.commandId ? { commandId: res.commandId } : {}),
      ...(res.reasonCode ? { reasonCode: res.reasonCode } : {}),
    };
    current.seenRequests.set(msg.requestId, ack);
    if (ctx.getBinding() === current && current.hostAlive) ctx.send(ack);
  }

  async function handleNormal(msg: AssistantToHostMessage): Promise<void> {
    if (msg.type === "assistant.hello") {
      if (msg.nonce !== ctx.getExpectedNonce()) {
        ctx.send({
          type: "host.helloAck",
          protocol: DESKTOP_ASSISTANT_BRIDGE_PROTOCOL,
          protocolVersion: DESKTOP_ASSISTANT_BRIDGE_VERSION,
          accepted: false,
          errorCode: "binding_mismatch",
          capabilities: [],
          binding: null,
        });
        return;
      }
      ctx.markHandshakeComplete(msg.assistantVersion);
      const active = ctx.getBinding();
      ctx.send({
        type: "host.helloAck",
        protocol: DESKTOP_ASSISTANT_BRIDGE_PROTOCOL,
        protocolVersion: DESKTOP_ASSISTANT_BRIDGE_VERSION,
        accepted: true,
        capabilities: msg.capabilities,
        binding: active
          ? {
              bindingId: active.bindingId,
              bindingGeneration: active.bindingGeneration,
              modeCapabilities: active.modeCapabilities,
            }
          : null,
      });
      return;
    }
    if (!ctx.isHandshakeComplete()) {
      ctx.sendError("handshake_required", "Handshake must succeed before business messages");
      return;
    }
    if (msg.type === "assistant.error") return;
    const current = ctx.getBinding();
    if (!ctx.matchesActiveBinding(msg.bindingId, msg.bindingGeneration) || !current) {
      ctx.sendError(
        "stale_generation",
        "Binding is no longer active or generation is stale",
        "requestId" in msg ? msg.requestId : undefined,
      );
      return;
    }
    if (msg.type === "assistant.resyncRequest") {
      if (current.latestProgress) ctx.send(current.latestProgress);
      return;
    }
    if (msg.type === "assistant.resetSession" || msg.type === "assistant.selectModel") {
      const cached = current.seenRequests.get(msg.requestId);
      if (cached) {
        ctx.send(cached);
        return;
      }
      const isReset = msg.type === "assistant.resetSession";
      const res = isReset
        ? ctx.hostPort.resetSession
          ? await ctx.hostPort
              .resetSession({
                ownerHostId: current.ownerHostId, workspacePath: current.workspacePath,
                workspaceIdentity: current.workspaceIdentity, sessionId: current.sessionId,
                bindingId: msg.bindingId, bindingGeneration: msg.bindingGeneration,
              })
              .catch(() => ({ status: "rejected" as const, reasonCode: "reset_failed" }))
          : { status: "rejected" as const, reasonCode: "reset_unsupported" }
        : ctx.hostPort.selectModel
          ? await ctx.hostPort
              .selectModel({ selection: msg.selection })
              .catch(() => ({ status: "rejected" as const, reasonCode: "select_model_failed" }))
          : { status: "rejected" as const, reasonCode: "select_model_unsupported" };
      const ack: HostToAssistantMessage = {
        type: "host.controlAck", requestId: msg.requestId, bindingId: msg.bindingId,
        bindingGeneration: msg.bindingGeneration, controlKind: isReset ? "resetSession" : "selectModel",
        status: res.status, ...(res.reasonCode ? { reasonCode: res.reasonCode } : {}),
      };
      current.seenRequests.set(msg.requestId, ack);
      if (ctx.getBinding() === current && current.hostAlive) ctx.send(ack);
      return;
    }
    if (msg.type === "assistant.navigate") {
      const res = await ctx.hostPort
        .navigate({ ownerWindowId: current.ownerWindowId, destination: msg.destination })
        .catch(() => ({ accepted: false, reasonCode: "navigation_failed" }));
      ctx.send({
        type: "host.navigateAck",
        requestId: msg.requestId,
        accepted: res.accepted,
        ...(res.reasonCode ? { reasonCode: res.reasonCode } : {}),
      });
      return;
    }
    if (msg.type === "assistant.submit") {
      await handleSubmit(current, msg);
    } else if (msg.type === "assistant.targetPreviewRequest") {
      if (!current.modeCapabilities[msg.mode] || !ctx.hostPort.requestTargetPreview) {
        ctx.send({
          type: "host.targetPreview",
          requestId: msg.requestId,
          bindingId: msg.bindingId,
          bindingGeneration: msg.bindingGeneration,
          mode: msg.mode,
          status: "capability_unavailable",
          reasonCode: "mode_not_allowed",
          candidates: [],
        });
        return;
      }
      const preview = await ctx.hostPort
        .requestTargetPreview({
          ownerHostId: current.ownerHostId,
          workspacePath: current.workspacePath,
          workspaceIdentity: current.workspaceIdentity,
          bindingId: msg.bindingId,
          bindingGeneration: msg.bindingGeneration,
          mode: msg.mode,
          scope: msg.scope,
          selectedWindow: msg.selectedWindow,
        })
        .catch(() => ({
          mode: msg.mode,
          status: "window_unavailable" as const,
          reasonCode: "target_preview_failed",
          candidates: [],
        }));
      if (ctx.getBinding() === current && current.hostAlive) {
        ctx.send({
          type: "host.targetPreview",
          requestId: msg.requestId,
          bindingId: msg.bindingId,
          bindingGeneration: msg.bindingGeneration,
          ...preview,
        });
      }
    } else if (msg.type === "assistant.boundsCommitted") {
      await ctx.hostPort
        .commitWindowBounds?.({
          ownerWindowId: current.ownerWindowId,
          x: msg.x,
          y: msg.y,
          width: msg.width,
          height: msg.height,
        })
        .catch(() => undefined);
    } else if (msg.type === "assistant.dictationStart") {
      await ctx.dictation.handleStart(current.ownerHostId, msg);
    } else if (msg.type === "assistant.dictationAudio") {
      ctx.dictation.handleAudio(msg);
    } else if (msg.type === "assistant.dictationFinish") {
      await ctx.dictation.handleFinish(msg);
    }
  }

  return function dispatch(msg: AssistantToHostMessage): void {
    if (isPriorityAssistantControlMessage(msg)) void handlePriorityAssistantControl(ctx, msg);
    else void handleNormal(msg);
  };
}
