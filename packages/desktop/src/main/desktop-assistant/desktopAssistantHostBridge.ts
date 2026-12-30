import { randomUUID } from "node:crypto";
import type { MessagePortMain } from "electron";
import {
  ChannelClient,
  MessagePortProtocol,
  ProxyChannel,
  type IDisposable,
  type MessagePortLike,
  type MessagePortPayload,
} from "@lcode/rpc";
import {
  ILCodeAgentService,
  ISettingService,
  IVoiceInputService,
  type VoiceChannelConfig,
  type VoiceLocalModelEntry,
} from "@lcode/services";
import type {
  DesktopAssistantNavDestination,
  HostToAssistantMessage,
} from "@lcode/shared/desktop-assistant";
import type { CuaTakeoverState } from "@lcode/shared/lcode-protocol-v4";
import type { DesktopAssistantHostPort } from "./desktopAssistantMessageRouter.js";

function wrapMainElectronPort(port: MessagePortMain): MessagePortLike {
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

export interface LocalHostAttachmentHandle {
  ownerHostId: string;
  port: MessagePortMain;
  detach: () => void;
}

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

export interface DesktopAssistantHostBridgeCallbacks {
  onNavigate(params: {
    ownerWindowId: number;
    destination: DesktopAssistantNavDestination;
  }): Promise<{ accepted: boolean; reasonCode?: string }>;
  onDictationEvent?: (event: DesktopAssistantDictationForwardEvent) => void;
  onVoiceConfigChanged?: () => void;
  onTakeoverState?: (state: CuaTakeoverState) => void;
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

/**
 * 将 Desktop Main 侧单个本地窗口的已有 Local Host attachment 适配为
 * `DesktopAssistantHostPort`（复用原 IVoiceInputService / ILCodeAgentService / ISettingService）。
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

  const subscriptions: IDisposable[] = [];
  let disposed = false;
  const seqCounterByAttempt = new Map<string, number>();

  subscriptions.push(
    voiceService.onDidChangeVoice(() => {
      if (!disposed) params.callbacks.onVoiceConfigChanged?.();
    }),
  );

  subscriptions.push(
    voiceService.onDidDictation((event) => {
      if (disposed) return;
      const nextSyntheticSeq = (seqCounterByAttempt.get(event.attemptId) ?? -1) + 1;
      const eventSeq = "seq" in event ? event.seq : nextSyntheticSeq;
      seqCounterByAttempt.set(event.attemptId, Math.max(nextSyntheticSeq, eventSeq));
      if (event.type === "final" || event.type === "error") {
        seqCounterByAttempt.delete(event.attemptId);
      }
      const mapped: DesktopAssistantDictationForwardEvent =
        event.type === "ready"
          ? {
              attemptId: event.attemptId,
              channelGeneration: event.generation,
              eventSeq,
              kind: "ready",
              channelLabel: event.channelName,
              ...(event.fallbackReason ? { reasonCode: event.fallbackReason } : {}),
            }
          : event.type === "fallback"
            ? {
                attemptId: event.attemptId,
                channelGeneration: event.generation,
                eventSeq,
                kind: "fallback",
                channelLabel: event.channelName,
                reasonCode: event.reason,
              }
            : event.type === "interim"
              ? {
                  attemptId: event.attemptId,
                  channelGeneration: event.generation,
                  eventSeq,
                  kind: "interim",
                  text: event.text,
                }
              : event.type === "final"
                ? {
                    attemptId: event.attemptId,
                    channelGeneration: event.generation,
                    eventSeq,
                    kind: "final",
                    text: event.text,
                  }
                : {
                    attemptId: event.attemptId,
                    channelGeneration: event.generation,
                    eventSeq,
                    kind: "error",
                    reasonCode: event.code,
                  };
      params.callbacks.onDictationEvent?.(mapped);
    }),
  );

  if (typeof agentService.onDynamicCuaTakeoverState === "function") {
    subscriptions.push(
      agentService.onDynamicCuaTakeoverState()((state) => {
        if (!disposed) params.callbacks.onTakeoverState?.(state);
      }),
    );
  }

  async function readVoiceSummary(): Promise<{
    locale: "zh-CN" | "en-US";
    voiceSummary: DesktopAssistantVoiceConfigSummary;
    assistantPlacement: "top" | "bottom" | "floating";
    alwaysOnTop: boolean;
    progressDetail: "compact" | "detailed";
    assistantEnabled: boolean;
  }> {
    const [settings, voiceSnapshot] = await Promise.all([
      settingService.get(),
      voiceService.getSnapshot().catch(() => ({
        schemaVersion: 1 as const,
        revision: 0,
        channels: [],
        localModels: [],
        isServerLocal: true,
      })),
    ]);
    const voiceSummary = summarizeVoiceAvailability({
      voiceInputEnabled: settings.voiceInputEnabled === true,
      channels: voiceSnapshot.channels,
      localModels: voiceSnapshot.localModels,
    });
    const pref = settings.desktopAssistant;
    return {
      locale: settings.locale === "en-US" ? "en-US" : "zh-CN",
      voiceSummary,
      assistantPlacement: pref?.placement ?? "top",
      alwaysOnTop: pref?.alwaysOnTop ?? true,
      progressDetail: pref?.progressDetail ?? "compact",
      assistantEnabled: pref?.enabled ?? true,
    };
  }

  const hostPort: DesktopAssistantHostPort = {
    async submitText(input) {
      // P1 仅允许纯文本 ask 问答，绝不附带屏幕/剪贴板，且不触碰主窗口未发送草稿。
      if (input.mode !== "ask") {
        return { status: "rejected", reasonCode: "mode_not_allowed" };
      }
      const ack = await agentService.sendConversationCommandV4({
        workspacePath: input.workspacePath,
        ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
        clientMode: "desktop-continuous",
        envelope: {
          commandId: randomUUID(),
          clientId: `desktop-assistant-${input.requestId}`,
          sessionId: input.sessionId,
          type: "sendText",
          payload: { text: input.text },
          issuedAt: Date.now(),
        },
      });
      if (ack.status === "accepted") return { status: "accepted", commandId: ack.commandId };
      if (ack.status === "duplicate") return { status: "duplicate", commandId: ack.commandId };
      if (ack.status === "rejected") {
        return { status: "rejected", reasonCode: ack.reasonCode, commandId: ack.commandId };
      }
      return { status: "unknown", reasonCode: ack.reasonCode, commandId: ack.commandId };
    },

    async navigate(input) {
      return params.callbacks.onNavigate(input);
    },

    async stopExecution(input) {
      const ack = await agentService.sendConversationCommandV4({
        workspacePath: input.workspacePath,
        ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
        clientMode: "desktop-continuous",
        envelope: {
          commandId: randomUUID(),
          clientId: "desktop-assistant-stop",
          sessionId: input.sessionId,
          type: "stop",
          payload: { expectedForegroundExecutionId: input.expectedForegroundExecutionId },
          issuedAt: Date.now(),
        },
      });
      if (ack.status === "accepted" || ack.status === "duplicate") return { status: "accepted" };
      return { status: "rejected", reasonCode: ack.reasonCode };
    },

    async takeOverComputerUse(input) {
      const ack = await agentService.sendConversationCommandV4({
        workspacePath: input.workspacePath,
        ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
        clientMode: "desktop-continuous",
        envelope: {
          commandId: randomUUID(),
          clientId: input.clientId,
          sessionId: input.sessionId,
          type: "takeOverComputerUse",
          payload: { expectedTurnId: input.expectedTurnId },
          issuedAt: Date.now(),
        },
      });
      if (ack.status === "accepted" || ack.status === "duplicate") return { status: "accepted" };
      if (ack.reasonCode === "fault.command.cuaStaleTurn") {
        return { status: "stale", reasonCode: ack.reasonCode };
      }
      return {
        status: "unconfirmed",
        reasonCode: ack.reasonCode ?? "fault.command.cuaReleaseUnconfirmed",
      };
    },

    async startDictation(input) {
      await voiceService.startDictation(input.attemptId, input.targetKey);
    },
    async pushAudio(input) {
      await voiceService.pushAudio(input.attemptId, input.seq, input.pcm);
    },
    async finishDictation(input) {
      await voiceService.finishDictation(input.attemptId);
    },
    async cancelDictation(input) {
      await voiceService.cancelDictation(input.attemptId);
    },
  };

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const sub of subscriptions) sub.dispose();
    subscriptions.length = 0;
    seqCounterByAttempt.clear();
    client.dispose();
    params.attachment.detach();
  }

  return {
    ownerHostId: params.attachment.ownerHostId,
    hostPort,
    readVoiceSummary,
    dispose,
  };
}

export type DesktopAssistantConfigSummaryPayload = Omit<
  Extract<HostToAssistantMessage, { type: "host.configSummary" }>,
  "type" | "bindingId" | "bindingGeneration"
>;
