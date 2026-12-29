import { VOICE_MAX_RECORDING_SECONDS } from "../model/voiceInputDefaults.js";
const FRAME_SAMPLES = 1600;
// 主通道失败时连接备用和重放已缓存音频可能超过 3 秒，为有序传输预留 12 秒缓冲。
const MAX_WAITING_FRAMES = 120;

/** AudioContext 已经重采样为 16 kHz 单声道，分帧与音量计算共享同一组样本。 */
export function createVoicePacketWriter(
  send: (seq: number, pcm: Uint8Array) => Promise<void>,
  onFailure: () => void,
  onLimit?: () => void,
) {
  let buffer = new DataView(new ArrayBuffer(FRAME_SAMPLES * 2));
  let offset = 0,
    seq = 0,
    waiting = 0;
  let samplesLeft = VOICE_MAX_RECORDING_SECONDS * 16000;
  let closed = false,
    cancelled = false;
  let pending = Promise.resolve();
  const cancel = () => {
    cancelled = true;
    closed = true;
    offset = 0;
  };
  const fail = () => {
    if (cancelled) return;
    cancel();
    onFailure();
  };
  const flush = () => {
    if (!offset || cancelled) return;
    if (waiting >= MAX_WAITING_FRAMES) {
      fail();
      return;
    }
    const bytes = new Uint8Array(buffer.buffer, 0, offset);
    buffer = new DataView(new ArrayBuffer(FRAME_SAMPLES * 2));
    offset = 0;
    waiting++;
    // 上一块的 RPC 确认后才发送下一块，取消后清空未发送帧。
    pending = pending.then(async () => {
      try {
        if (!cancelled) await send(seq++, bytes);
      } catch {
        fail();
      } finally {
        waiting--;
      }
    });
  };
  return {
    append(samples: Float32Array) {
      if (closed) return;
      for (const value of samples) {
        const sample = Math.max(-1, Math.min(1, value));
        buffer.setInt16(offset, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
        offset += 2;
        if (offset === buffer.byteLength) flush();
        if (cancelled) return;
        // 渲染线程的计时器可能被节流，不能让超限尾包导致整段被 Host 拒绝。
        if (--samplesLeft === 0) {
          closed = true;
          onLimit?.();
          return;
        }
      }
    },
    finish() {
      closed = true;
      flush();
      return pending;
    },
    cancel,
  };
}
