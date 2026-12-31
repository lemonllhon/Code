import type { VoiceChannelConfig, VoiceDictationEvent } from "./contract.js";
import { allowed, identity } from "./config.js";
import { VoiceError, type OpenVoice, type VoiceErrorCode, type VoiceRecognizer } from "./ports.js";

const maxAudio = 120 * 32000;
type Options = {
  attemptId: string;
  channels: VoiceChannelConfig[];
  emit: (event: VoiceDictationEvent) => void;
  open: OpenVoice;
  current: () => Promise<VoiceChannelConfig[]>;
  failed: (c: VoiceChannelConfig, err: VoiceError) => Promise<void>;
  done: () => void;
};

export function voiceError(error: unknown) {
  return error instanceof VoiceError ? error : new VoiceError("network_error");
}

/** 串行化音频、异步断线和结束动作。取消独立于队列，立即打断连接和待定稿请求。 */
export function createDictation({
  attemptId,
  channels,
  emit,
  open,
  current,
  failed,
  done,
}: Options) {
  const frames: Uint8Array[] = [];
  let size = 0,
    received = 0,
    speech = false,
    closed = false,
    finishing = false;
  let index = -1,
    generation = 0,
    outSeq = 0,
    ready = false;
  let recognizer: VoiceRecognizer | undefined;
  let controller: AbortController | undefined;
  let chain = Promise.resolve();
  const lifetime = setTimeout(() => stop("timeout"), 180000);
  lifetime.unref();

  function drop() {
    const old = controller;
    controller = undefined;
    old?.abort();
    recognizer?.close();
    recognizer = undefined;
  }
  function stop(code?: VoiceErrorCode, noSpeech = false) {
    if (closed) return;
    closed = true;
    clearTimeout(lifetime);
    drop();
    frames.length = 0;
    done();
    if (code)
      emit({ type: "error", attemptId, generation, code, ...(noSpeech ? { noSpeech: true } : {}) });
  }
  function enqueue(fn: () => Promise<void>) {
    const result = chain.then(async () => {
      if (!closed) await fn();
    });
    chain = result.catch(() => stop("backend_unavailable"));
    return result;
  }
  function same(c: VoiceChannelConfig, latest: VoiceChannelConfig[]) {
    return latest.some(
      (item) =>
        item.id === c.id &&
        item.configRevision === c.configRevision &&
        identity(item) === identity(c) &&
        allowed(item) &&
        (index === 0 || item.allowAsFallback),
    );
  }
  function check(latest: VoiceChannelConfig[]) {
    const c = channels[index];
    if (c && controller && !same(c, latest)) stop("aborted");
  }
  async function choose(reason?: VoiceError) {
    while (!closed) {
      const previous = channels[index];
      drop();
      if (reason && previous) {
        if (reason.code === "aborted") {
          stop(reason.code);
          return;
        }
        await failed(previous, reason);
        if (reason.code === "unknown_paid_outcome" || (frames.length && !speech)) {
          stop(reason.code);
          return;
        }
      }
      if (closed) return;
      const latest = await current();
      if (closed) return;
      let channel: VoiceChannelConfig | undefined;
      while (++index < channels.length) {
        const candidate = channels[index]!;
        if (same(candidate, latest)) {
          channel = candidate;
          break;
        }
      }
      if (!channel) {
        stop(reason?.code ?? "no_available_channel");
        return;
      }
      const token = new AbortController();
      controller = token;
      const turn = ++generation;
      const active = () => !closed && controller === token;
      try {
        const next = await open(channel, {
          signal: token.signal,
          onInterim: (text) => {
            if (active())
              emit({ type: "interim", attemptId, generation: turn, seq: ++outSeq, text });
          },
          onFailure: (error) => {
            if (active())
              void enqueue(async () => {
                if (active()) await choose(voiceError(error));
              });
          },
        });
        if (!active()) {
          next.close();
          return;
        }
        recognizer = next;
        // 连接或模型加载期间可能撤销授权，重放缓存前再向所有者确认一次。
        check(await current());
        if (!active()) return;
        const common = {
          attemptId,
          generation: turn,
          channelId: channel.id,
          channelName: channel.name,
          isBatchOnly: channel.kind === "aiProvider",
        };
        if (!ready) emit({ ...common, type: "ready", fallbackReason: reason?.code });
        else emit({ ...common, type: "fallback", reason: reason?.code ?? "network_error" });
        ready = true;
        for (const frame of frames) {
          if (!active()) return;
          await next.push(frame);
        }
        return;
      } catch (e) {
        reason = voiceError(e);
      }
    }
  }
  function push(seq: number, pcm: Uint8Array) {
    if (closed || finishing) throw new Error("Recording already stopped");
    if (Number.isSafeInteger(seq) && seq >= 0 && seq < received) return Promise.resolve();
    if (
      seq !== received ||
      received - frames.length >= 32 ||
      !(pcm instanceof Uint8Array) ||
      !pcm.length ||
      pcm.length > 3200 ||
      pcm.length % 2 ||
      size + pcm.length > maxAudio ||
      received >= 1210
    ) {
      stop("aborted");
      throw new Error("Invalid voice frame");
    }
    const bytes = Uint8Array.from(pcm);
    size += bytes.length;
    received++;
    return enqueue(async () => {
      // 只有队首才进入可重放缓存，避免切换服务时把尚未消费的帧发送两遍。
      const data = new DataView(bytes.buffer);
      for (let i = 0; !speech && i < bytes.length; i += 2)
        if (Math.abs(data.getInt16(i, true)) > 128) speech = true;
      frames.push(bytes);
      try {
        await recognizer!.push(bytes);
      } catch (e) {
        await choose(voiceError(e));
      }
    });
  }
  function finish() {
    if (finishing || closed) return chain;
    finishing = true;
    return enqueue(async () => {
      if (!speech) {
        stop("aborted", true);
        return;
      }
      while (!closed && recognizer) {
        check(await current());
        if (closed) return;
        try {
          const text = (await recognizer.finish()).trim();
          if (closed) return;
          check(await current());
          if (closed) return;
          if (!text) {
            stop("aborted", true);
            return;
          }
          stop();
          emit({ type: "final", attemptId, generation, seq: ++outSeq, text });
          return;
        } catch (e) {
          await choose(voiceError(e));
        }
      }
    });
  }
  return {
    attemptId,
    check,
    start: () => enqueue(() => choose()),
    push,
    finish,
    cancel: () => stop("aborted"),
  };
}
