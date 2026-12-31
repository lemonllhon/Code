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

type StartMessage = Extract<AssistantToHostMessage, { type: "assistant.dictationStart" }>;
type RelayEvent = Omit<
  Extract<HostToAssistantMessage, { type: "host.dictationEvent" }>,
  "type" | "bindingId" | "bindingGeneration"
>;

interface ActiveDictationRun {
  start: StartMessage;
  ownerHostId: string;
  lease: LocalAudioCaptureLeaseGrant;
  expectedSeq: number;
  tail: Promise<void>;
  started: boolean;
  phase: "recording" | "draining" | "finishing" | "between";
  channelGeneration: number;
  eventSeq: number;
  lastTranscriptSeq: number;
}

/** 采音租约覆盖整个连续对话，音频队列与转写事件只属于本句。 */
export function createDesktopAssistantDictationRelay(options: {
  assistantHolderId: string;
  captureLease: ReturnType<typeof createLocalAudioCaptureLease>;
  port: DesktopAssistantDictationPort;
  send(message: HostToAssistantMessage): unknown;
  sendError(code: DesktopAssistantBridgeErrorCode, message: string, requestId?: string): void;
  isBindingCurrent(bindingId: string, bindingGeneration: number): boolean;
}) {
  let active: ActiveDictationRun | null = null;

  function matches(
    run: ActiveDictationRun,
    msg: Pick<StartMessage, "bindingId" | "bindingGeneration" | "attemptId">,
  ): boolean {
    return (
      active === run &&
      run.start.attemptId === msg.attemptId &&
      run.start.bindingId === msg.bindingId &&
      run.start.bindingGeneration === msg.bindingGeneration &&
      options.isBindingCurrent(msg.bindingId, msg.bindingGeneration)
    );
  }

  function send(start: StartMessage, event: RelayEvent): boolean {
    return (
      options.send({
        type: "host.dictationEvent",
        bindingId: start.bindingId,
        bindingGeneration: start.bindingGeneration,
        ...event,
      }) !== false
    );
  }

  function localEvent(run: ActiveDictationRun, kind: "ready" | "error", reasonCode?: string) {
    send(run.start, {
      attemptId: run.start.attemptId,
      channelGeneration: run.channelGeneration,
      eventSeq: ++run.eventSeq,
      kind,
      ...(reasonCode ? { reasonCode } : {}),
    });
  }

  const owner = (run: ActiveDictationRun) => ({
    ownerHostId: run.ownerHostId,
    attemptId: run.start.attemptId,
  });

  async function cancelActive(notifyHost: boolean): Promise<void> {
    const run = active;
    if (!run) return;
    // 在任何 await 前切断旧队列与事件，取消不必排在模型加载、推帧或识别之后。
    active = null;
    options.captureLease.release(run.lease);
    if (notifyHost && run.started && run.phase !== "between") {
      try {
        await options.port.cancelDictation(owner(run));
      } catch (_cancelIgnored) {
        // 清理期间原 Host 可能已退出；本地采音租约已先释放。
        void _cancelIgnored;
      }
    }
  }

  function fail(run: ActiveDictationRun, reasonCode: string) {
    if (!matches(run, run.start)) return;
    void cancelActive(true);
    localEvent(run, "error", reasonCode);
  }

  function forwardEvent(event: RelayEvent): boolean {
    const run = active;
    if (
      !run ||
      !matches(run, run.start) ||
      !run.started ||
      run.phase === "between" ||
      run.start.attemptId !== event.attemptId ||
      event.channelGeneration < run.channelGeneration ||
      (event.kind === "final" && run.phase !== "finishing")
    )
      return false;
    if (event.channelGeneration !== run.channelGeneration) {
      run.channelGeneration = event.channelGeneration;
      run.eventSeq = -1;
      run.lastTranscriptSeq = -1;
    }
    // 原始字幕序号只由识别端生成。丢弃乱序字幕，避免旧的停止口令覆盖已修正的内容。
    if (event.kind === "interim" || event.kind === "final") {
      if (event.eventSeq <= run.lastTranscriptSeq) return false;
      run.lastTranscriptSeq = event.eventSeq;
    }
    // ready/fallback 可由桥接层补号，不能让合成序号与真实 final 重号而被 Rust 去重。
    if (event.kind === "ready" && run.eventSeq >= 0) return false;
    run.eventSeq = Math.max(run.eventSeq + 1, event.eventSeq);
    // 静音断句与撤权都可能得到 aborted。仅正常结束的空句可继续录音。
    if (
      event.kind === "error" &&
      event.reasonCode === "no_speech" &&
      run.phase === "finishing" &&
      run.start.continuous
    ) {
      run.phase = "between";
      return send(run.start, {
        attemptId: event.attemptId,
        channelGeneration: run.channelGeneration,
        eventSeq: run.eventSeq,
        kind: "final",
      });
    }
    if (event.kind === "final" && run.start.continuous) {
      // Host 在发 final 前已结束本句。先允许下一句接管，再回传 final，避免连续开始误报 busy。
      run.phase = "between";
    } else if (event.kind === "final" || event.kind === "error" || event.kind === "busy") {
      void cancelActive(false);
    }
    return send(run.start, { ...event, eventSeq: run.eventSeq });
  }

  async function openChannel(run: ActiveDictationRun): Promise<void> {
    run.started = true;
    try {
      await options.port.startDictation({ ...owner(run), targetKey: run.start.targetKey });
      if (matches(run, run.start) && run.eventSeq < 0) localEvent(run, "ready");
    } catch {
      fail(run, "dictation_start_failed");
    }
  }

  async function handleStart(ownerHostId: string, msg: StartMessage): Promise<void> {
    if (!options.isBindingCurrent(msg.bindingId, msg.bindingGeneration)) return;
    if (active && matches(active, msg)) return;
    const previous = active;
    const resume =
      previous?.phase === "between" &&
      msg.continuous &&
      previous.ownerHostId === ownerHostId &&
      previous.start.bindingId === msg.bindingId &&
      previous.start.bindingGeneration === msg.bindingGeneration;
    const acquired = previous
      ? null
      : options.captureLease.acquire({
          holderKind: "assistant",
          holderId: options.assistantHolderId,
        });
    const lease = resume ? previous.lease : acquired?.acquired ? acquired : null;
    if (!lease) {
      send(msg, {
        attemptId: msg.attemptId,
        channelGeneration: 0,
        eventSeq: 0,
        kind: "busy",
        reasonCode: previous ? "assistant_dictation_active" : "capture_occupied",
      });
      return;
    }
    const run: ActiveDictationRun = {
      start: msg,
      ownerHostId,
      expectedSeq: 0,
      lease,
      tail: Promise.resolve(),
      phase: "recording",
      started: false,
      channelGeneration: 0,
      eventSeq: -1,
      lastTranscriptSeq: -1,
    };
    active = run;
    if (msg.continuous) {
      // 仅占用本机麦克风，等 Rust 检出人声并发来首包后再启动真实 ASR。
      localEvent(run, "ready");
    } else {
      run.tail = openChannel(run);
      await run.tail;
    }
  }

  function handleAudio(
    msg: Extract<AssistantToHostMessage, { type: "assistant.dictationAudio" }>,
  ): void {
    const run = active;
    if (!run || run.phase !== "recording" || !matches(run, msg)) return;
    const pcm = decodeStrictAudioPcmBase64(msg.pcmBase64);
    if (!pcm || msg.seq !== run.expectedSeq || msg.seq >= DESKTOP_ASSISTANT_MAX_AUDIO_FRAMES) {
      fail(run, "audio_limit_exceeded");
      options.sendError("audio_limit_exceeded", "Audio frame sequence mismatch or limit exceeded");
      return;
    }
    run.expectedSeq += 1;
    // stdio 逐帧并发进入路由，必须在入队时捕获本句，不能等旧帧出队才读取 active。
    if (!run.started) run.tail = openChannel(run);
    run.tail = run.tail.then(async () => {
      if (!matches(run, msg)) return;
      try {
        await options.port.pushAudio({ ...owner(run), seq: msg.seq, pcm });
      } catch {
        fail(run, "dictation_audio_failed");
      }
    });
  }

  async function handleFinish(
    msg: Extract<AssistantToHostMessage, { type: "assistant.dictationFinish" }>,
  ): Promise<void> {
    const run = active;
    if (!run || run.phase !== "recording" || !matches(run, msg)) return;
    if (!run.started) {
      fail(run, "dictation_empty");
      return;
    }
    run.phase = "draining";
    await run.tail;
    if (!matches(run, msg)) return;
    // RPC 返回与终态事件可能交错；直到收到终态前保留取消入口和租约。
    run.phase = "finishing";
    try {
      await options.port.finishDictation(owner(run));
    } catch {
      if (run.phase === "finishing") fail(run, "dictation_finish_failed");
    }
  }

  async function handleCancel(attemptId: string): Promise<void> {
    if (active?.start.attemptId === attemptId) await cancelActive(true);
  }

  return {
    handleStart,
    handleAudio,
    handleFinish,
    handleCancel,
    forwardEvent,
    cancelActive,
    hasActiveDictation: () => active !== null,
  };
}
