import { randomUUID } from "node:crypto";
import type { MessagePortMain } from "electron";
import type { MessagePortLike, MessagePortPayload } from "@lcode/rpc";
import type {
  CuaAssistantCapabilities,
  ILCodeAgentService,
  VoiceChannelConfig,
  VoiceLocalModelEntry,
} from "@lcode/services";
import { isRemoteWorkspaceIdentity } from "@lcode/shared";
import type {
  AssistantApprovalDecision,
  DesktopAssistantModeCapabilities,
  HostToAssistantMessage,
} from "@lcode/shared/desktop-assistant";
import type { CuaTakeoverState } from "@lcode/shared/lcode-protocol-v4";

export interface DesktopAssistantVoiceConfigSummary {
  enabled: boolean;
  available: boolean;
  primaryChannelLabel?: string;
  fallbackCount: number;
}

export type DesktopAssistantDictationForwardEvent = Omit<
  Extract<HostToAssistantMessage, { type: "host.dictationEvent" }>,
  "type" | "bindingId" | "bindingGeneration"
>;

export function wrapMainElectronPort(port: MessagePortMain): MessagePortLike {
  return {
    addEventListener(_type: "message", listener: (e: { data: MessagePortPayload }) => void) {
      port.on("message", listener);
    },
    removeEventListener(_type: "message", listener: (e: { data: MessagePortPayload }) => void) {
      port.off("message", listener);
    },
    postMessage(data: MessagePortPayload) {
      port.postMessage(data);
    },
    start() {
      port.start();
    },
    close() {
      port.close();
    },
  };
}

/** 复用与主输入框一致的通道可用性规则，确保助手不自行发明第二套语音判定。 */
export function summarizeVoiceAvailability(params: {
  voiceInputEnabled: boolean;
  channels: readonly VoiceChannelConfig[];
  localModels: readonly VoiceLocalModelEntry[];
  nowMs?: number;
}): DesktopAssistantVoiceConfigSummary {
  const nowMs = params.nowMs ?? Date.now();
  const ready = params.channels.filter((channel) => {
    if (!channel.enabled) return false;
    if (
      (channel.kind === "funasr" || channel.kind === "aiProvider") &&
      !channel.remoteConsentAccepted
    ) {
      return false;
    }
    if (channel.kind === "local") {
      const model = params.localModels.find((entry) => entry.id === channel.local?.modelId);
      if (model && model.status !== "downloaded") return false;
    }
    if (
      channel.probe.status !== "passed" ||
      channel.probe.testedRevision !== channel.configRevision
    ) {
      return false;
    }
    if (channel.probe.cooldownUntil) {
      const untilMs = Date.parse(channel.probe.cooldownUntil);
      if (Number.isFinite(untilMs) && untilMs > nowMs) return false;
    }
    return true;
  });
  const effective = ready.filter((ch, index) => (index === 0 ? true : ch.allowAsFallback));
  const primary = effective[0];
  return {
    enabled: params.voiceInputEnabled,
    available: params.voiceInputEnabled && Boolean(primary),
    ...(primary?.name ? { primaryChannelLabel: primary.name } : {}),
    fallbackCount: Math.max(0, effective.length - 1),
  };
}

export function resolveModeCapabilitiesFromCua(
  caps?: CuaAssistantCapabilities,
): DesktopAssistantModeCapabilities {
  const ready = Boolean(caps?.cuaEnabled && caps?.helperCompatible && caps?.permissionsReady);
  return { ask: true, look: ready, act: ready };
}

export function assertLocalDesktopAssistantBinding(target: {
  clientMode: "desktop-continuous" | "web-remote-replayable";
  remoteSessionId?: string;
  workspaceIdentity?: string;
  workspacePath: string;
  sessionId: string;
}): void {
  if (
    target.clientMode !== "desktop-continuous" ||
    target.remoteSessionId ||
    isRemoteWorkspaceIdentity(target.workspaceIdentity ?? "") ||
    !target.workspacePath.trim() ||
    !target.sessionId.trim()
  ) {
    throw Object.assign(
      new Error("Desktop assistant only supports local desktop-continuous sessions"),
      { code: "local_only" as const },
    );
  }
}

export function buildAssistantProgressFrame(
  binding: { bindingId: string; bindingGeneration: number; progressSeq: number },
  update: {
    phase: Extract<HostToAssistantMessage, { type: "host.progress" }>["phase"];
    stepSummary?: string;
    targetAppDisplayName?: string;
    activeForegroundExecutionId?: string;
    cuaTurn?: { turnId: string; toolCallId: string };
    takeoverState?: CuaTakeoverState;
    pendingApproval?: Extract<HostToAssistantMessage, { type: "host.progress" }>["pendingApproval"];
  },
): Extract<HostToAssistantMessage, { type: "host.progress" }> {
  return {
    type: "host.progress",
    bindingId: binding.bindingId,
    bindingGeneration: binding.bindingGeneration,
    progressSeq: binding.progressSeq,
    phase: update.phase,
    ...(update.stepSummary ? { stepSummary: update.stepSummary } : {}),
    ...(update.targetAppDisplayName ? { targetAppDisplayName: update.targetAppDisplayName } : {}),
    ...(update.activeForegroundExecutionId
      ? { activeForegroundExecutionId: update.activeForegroundExecutionId }
      : {}),
    ...(update.cuaTurn ? { cuaTurn: update.cuaTurn } : {}),
    ...(update.takeoverState
      ? {
          takeoverState: {
            turnId: update.takeoverState.turnId,
            state: update.takeoverState.state,
            seq: update.takeoverState.seq,
            ...(update.takeoverState.reasonCode
              ? { reasonCode: update.takeoverState.reasonCode }
              : {}),
          },
        }
      : {}),
    ...(update.pendingApproval ? { pendingApproval: update.pendingApproval } : {}),
  };
}

export async function ensureBridgeAgentV4Handshake(params: {
  agentService: {
    helloConversationV4?: () => Promise<unknown>;
    initializeConversationV4?: (payload: {
      kind: "clientHello";
      protocolVersion: 3;
      clientId: string;
      clientKind: "desktop";
      appVersion: string;
      capabilities: { workspaceHookReviewUi: true };
    }) => Promise<void>;
  };
  clientId: string;
}): Promise<void> {
  if (
    typeof params.agentService.helloConversationV4 !== "function" ||
    typeof params.agentService.initializeConversationV4 !== "function"
  ) {
    return;
  }
  await params.agentService.helloConversationV4();
  await params.agentService.initializeConversationV4({
    kind: "clientHello",
    protocolVersion: 3,
    clientId: params.clientId,
    clientKind: "desktop",
    appVersion: "lcode-dive-host-bridge",
    capabilities: { workspaceHookReviewUi: true },
  });
}

export async function resolveBridgeApprovalViaV4(params: {
  agentService: ILCodeAgentService;
  clientId: string;
  ensureReady: () => Promise<void>;
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId: string;
  interactionId: string;
  decision: AssistantApprovalDecision;
  optionId?: string;
}): Promise<{ status: "accepted" | "duplicate" | "rejected" | "stale"; reasonCode?: string }> {
  await params.ensureReady();
  const ack = await params.agentService.sendConversationCommandV4({
    workspacePath: params.workspacePath,
    ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
    clientMode: "desktop-continuous",
    envelope: {
      commandId: randomUUID(),
      clientId: params.clientId,
      sessionId: params.sessionId,
      type: "resolveInteraction",
      payload: {
        interactionId: params.interactionId,
        answer: {
          ...(params.optionId ? { optionId: params.optionId } : {}),
          action: params.decision === "allowOnce" ? "accept" : "decline",
        },
      },
      issuedAt: Date.now(),
    },
  });
  if (ack.status === "accepted") return { status: "accepted" };
  if (ack.status === "duplicate") return { status: "duplicate" };
  if (ack.reasonCode === "proto.alreadyResolved") {
    return { status: "stale", reasonCode: ack.reasonCode };
  }
  return { status: "rejected", reasonCode: ack.reasonCode };
}

export function mapVoiceDictationEvent(
  event: {
    type: string;
    attemptId: string;
    generation: number;
    seq?: number;
    channelName?: string;
    fallbackReason?: string;
    reason?: string;
    text?: string;
    code?: string;
  },
  seqCounterByAttempt: Map<string, number>,
): DesktopAssistantDictationForwardEvent {
  const nextSyntheticSeq = (seqCounterByAttempt.get(event.attemptId) ?? -1) + 1;
  const eventSeq = typeof event.seq === "number" ? event.seq : nextSyntheticSeq;
  seqCounterByAttempt.set(event.attemptId, Math.max(nextSyntheticSeq, eventSeq));
  if (event.type === "final" || event.type === "error") {
    seqCounterByAttempt.delete(event.attemptId);
  }
  if (event.type === "ready") {
    return {
      attemptId: event.attemptId,
      channelGeneration: event.generation,
      eventSeq,
      kind: "ready",
      channelLabel: event.channelName,
      ...(event.fallbackReason ? { reasonCode: event.fallbackReason } : {}),
    };
  }
  if (event.type === "fallback") {
    return {
      attemptId: event.attemptId,
      channelGeneration: event.generation,
      eventSeq,
      kind: "fallback",
      channelLabel: event.channelName,
      reasonCode: event.reason,
    };
  }
  if (event.type === "interim") {
    return {
      attemptId: event.attemptId,
      channelGeneration: event.generation,
      eventSeq,
      kind: "interim",
      text: event.text,
    };
  }
  if (event.type === "final") {
    return {
      attemptId: event.attemptId,
      channelGeneration: event.generation,
      eventSeq,
      kind: "final",
      text: event.text,
    };
  }
  return {
    attemptId: event.attemptId,
    channelGeneration: event.generation,
    eventSeq,
    kind: "error",
    reasonCode: event.code,
  };
}
