import {
  DESKTOP_ASSISTANT_MAX_AUDIO_FRAMES,
  decodeStrictAudioPcmBase64,
  type AssistantToHostMessage,
  type DesktopAssistantBridgeErrorCode,
  type HostToAssistantMessage,
} from "@lcode/shared/desktop-assistant";
import type {
  LocalAudioCaptureLeaseGrant,
  createLocalAudioCaptureLease,
} from "./localAudioCaptureLease.js";

export interface DesktopAssistantDictationPort {
  startDictation(params: {
    ownerHostId: string;
    attemptId: string;
    targetKey: string;
  }): Promise<void>;
  pushAudio(params: {
    ownerHostId: string;
    attemptId: string;
    seq: number;
    pcm: Uint8Array;
  }): Promise<void>;
  finishDictation(params: { ownerHostId: string; attemptId: string }): Promise<void>;
  cancelDictation(params: { ownerHostId: string; attemptId: string }): Promise<void>;
}

interface ActiveDictationRun {
  bindingId: string;
  bindingGeneration: number;
  ownerHostId: string;
  attemptId: string;
  expectedSeq: number;
  lease: LocalAudioCaptureLeaseGrant;
  cancelled: boolean;
}

/**
 * 桌面助手受限听写中继：管理本机采音租约、有序 PCM 分帧与背压队列。
 * 取消、绑定失效或助手异常退出时立即释放采音租约并丢弃积压音频帧。
 */
export function createDesktopAssistantDictationRelay(options: {
  assistantHolderId: string;
  captureLease: ReturnType<typeof createLocalAudioCaptureLease>;
  port: DesktopAssistantDictationPort;
  send(message: HostToAssistantMessage): void;
  sendError(code: DesktopAssistantBridgeErrorCode, message: string, requestId?: string): void;
  isBindingCurrent(bindingId: string, bindingGeneration: number): boolean;
}) {
  let active: ActiveDictationRun | null = null;
  let audioQueueTail: Promise<void> = Promise.resolve();

  async function cancelActive(notifyHost: boolean): Promise<void> {
    const current = active;
    if (!current) return;
    current.cancelled = true;
    active = null;
    options.captureLease.release({
      leaseId: current.lease.leaseId,
      generation: current.lease.generation,
    });
    // 助手异常退出时 binding 已被立即清空，但原 Host 仍存活；必须按调用方传入的 hostAlive 决定是否通知取消听写。
    if (notifyHost) {
      try {
        await options.port.cancelDictation({
          ownerHostId: current.ownerHostId,
          attemptId: current.attemptId,
        });
      } catch (_cancelIgnored) {
        // 清理期间原 Host 可能已退出；本地采音租约已先释放，不会阻塞后续窗口。
        void _cancelIgnored;
      }
    }
  }

  async function handleStart(
    ownerHostId: string,
    msg: Extract<AssistantToHostMessage, { type: "assistant.dictationStart" }>,
  ): Promise<void> {
    if (active) {
      options.send({
        type: "host.dictationEvent",
        bindingId: msg.bindingId,
        bindingGeneration: msg.bindingGeneration,
        attemptId: msg.attemptId,
        channelGeneration: 0,
        eventSeq: 0,
        kind: "busy",
        reasonCode: "assistant_dictation_active",
      });
      return;
    }
    const lease = options.captureLease.acquire({
      holderKind: "assistant",
      holderId: options.assistantHolderId,
    });
    if (!lease.acquired) {
      options.send({
        type: "host.dictationEvent",
        bindingId: msg.bindingId,
        bindingGeneration: msg.bindingGeneration,
        attemptId: msg.attemptId,
        channelGeneration: 0,
        eventSeq: 0,
        kind: "busy",
        reasonCode: "capture_occupied",
      });
      return;
    }
    const run: ActiveDictationRun = {
      bindingId: msg.bindingId,
      bindingGeneration: msg.bindingGeneration,
      ownerHostId,
      attemptId: msg.attemptId,
      expectedSeq: 0,
      lease,
      cancelled: false,
    };
    active = run;
    try {
      await options.port.startDictation({
        ownerHostId,
        attemptId: msg.attemptId,
        targetKey: msg.targetKey,
      });
      if (active === run && !run.cancelled) {
        options.send({
          type: "host.dictationEvent",
          bindingId: msg.bindingId,
          bindingGeneration: msg.bindingGeneration,
          attemptId: msg.attemptId,
          channelGeneration: 0,
          eventSeq: 0,
          kind: "ready",
        });
      }
    } catch (_startFailed) {
      // 启动失败立刻归还本机采音租约并通知前端，绝不偷偷切到其他未授权通道。
      void _startFailed;
      if (active === run) active = null;
      options.captureLease.release({ leaseId: lease.leaseId, generation: lease.generation });
      options.send({
        type: "host.dictationEvent",
        bindingId: msg.bindingId,
        bindingGeneration: msg.bindingGeneration,
        attemptId: msg.attemptId,
        channelGeneration: 0,
        eventSeq: 0,
        kind: "error",
        reasonCode: "dictation_start_failed",
      });
    }
  }

  function handleAudio(
    msg: Extract<AssistantToHostMessage, { type: "assistant.dictationAudio" }>,
  ): void {
    audioQueueTail = audioQueueTail.then(async () => {
      const run = active;
      if (
        !run ||
        run.cancelled ||
        run.attemptId !== msg.attemptId ||
        !options.isBindingCurrent(msg.bindingId, msg.bindingGeneration)
      ) {
        return;
      }
      const pcm = decodeStrictAudioPcmBase64(msg.pcmBase64);
      if (!pcm || msg.seq !== run.expectedSeq || msg.seq >= DESKTOP_ASSISTANT_MAX_AUDIO_FRAMES) {
        await cancelActive(true);
        options.sendError(
          "audio_limit_exceeded",
          "Audio frame sequence mismatch or limit exceeded",
        );
        return;
      }
      run.expectedSeq += 1;
      try {
        await options.port.pushAudio({
          ownerHostId: run.ownerHostId,
          attemptId: msg.attemptId,
          seq: msg.seq,
          pcm,
        });
      } catch (_pushFailed) {
        void _pushFailed;
        await cancelActive(true);
      }
    });
  }

  async function handleFinish(
    msg: Extract<AssistantToHostMessage, { type: "assistant.dictationFinish" }>,
  ): Promise<void> {
    await audioQueueTail;
    const run = active;
    if (!run || run.cancelled || run.attemptId !== msg.attemptId) return;
    active = null;
    options.captureLease.release({ leaseId: run.lease.leaseId, generation: run.lease.generation });
    try {
      await options.port.finishDictation({
        ownerHostId: run.ownerHostId,
        attemptId: msg.attemptId,
      });
    } catch (_finishFailed) {
      void _finishFailed;
      options.send({
        type: "host.dictationEvent",
        bindingId: msg.bindingId,
        bindingGeneration: msg.bindingGeneration,
        attemptId: msg.attemptId,
        channelGeneration: 0,
        eventSeq: 1,
        kind: "error",
        reasonCode: "dictation_finish_failed",
      });
    }
  }

  async function handleCancel(attemptId: string): Promise<void> {
    if (active?.attemptId === attemptId) await cancelActive(true);
  }

  return {
    handleStart,
    handleAudio,
    handleFinish,
    handleCancel,
    cancelActive,
    hasActiveDictation: () => active !== null,
  };
}
