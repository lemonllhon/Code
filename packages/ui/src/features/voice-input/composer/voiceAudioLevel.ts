import { createVoicePacketWriter } from "./voicePackets.js";

import type { IPlatformService } from "@lcode/shared";
type PrepareCapture = NonNullable<IPlatformService["prepareVoiceCapture"]>;
export type VoiceAudioLevelHandle = NonNullable<Awaited<ReturnType<PrepareCapture>>>;

export async function startVoiceAudioLevelMonitor(
  options: Parameters<PrepareCapture>[0],
): Promise<VoiceAudioLevelHandle | null> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("No microphone capture");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
  const writer = createVoicePacketWriter(
    options.onPacket,
    () => options.onError("network_error"),
    options.onLimit,
  );
  let ctx: AudioContext | undefined, node: AudioWorkletNode | undefined;
  let active = false,
    stopped = false;
  let finishAck: (() => void) | undefined;
  const closeDevice = () => {
    for (const t of stream.getTracks()) t.stop();
  };
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    options.signal?.removeEventListener("abort", stop);
    closeDevice();
    node?.port.close();
    node?.disconnect();
    if (ctx) void ctx.close().catch(() => undefined);
    finishAck?.();
  };
  const stop = () => {
    writer.cancel();
    cleanup();
  };
  try {
    options.signal?.addEventListener("abort", stop, { once: true });
    if (options.signal?.aborted || !options.shouldContinue()) {
      stop();
      return null;
    }
    ctx = new AudioContext({ sampleRate: 16000 });
    if (ctx.sampleRate !== 16000) throw new Error("Unsupported capture format");
    // Electron 的 CSP 禁止内联 data: 模块。强制 Vite 输出同源 worklet 资源。
    await ctx.audioWorklet.addModule(
      new URL("./voiceCaptureProcessor.js?no-inline", import.meta.url).href,
    );
    if (!options.shouldContinue()) {
      stop();
      return null;
    }
    const source = ctx.createMediaStreamSource(stream);
    node = new AudioWorkletNode(ctx, "lcode-voice-capture", {
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: "explicit",
    });
    const deviceFailed = () => {
      if (!stopped && options.shouldContinue()) options.onError("device_unavailable");
    };
    for (const track of stream.getTracks())
      track.addEventListener("ended", deviceFailed, { once: true });
    node.onprocessorerror = deviceFailed;
    let samples = 0,
      energy = 0;
    node.port.onmessage = (event: MessageEvent<Float32Array | null>) => {
      if (event.data === null) {
        finishAck?.();
        return;
      }
      if (!options.shouldContinue() || stopped) return;
      writer.append(event.data);
      for (const sample of event.data) energy += sample * sample;
      samples += event.data.length;
      if (samples >= 800) {
        options.onLevel(Math.min(1, Math.sqrt(energy / samples) * 5));
        samples = 0;
        energy = 0;
      }
    };
    if (ctx.state === "suspended") await ctx.resume();
    if (!options.shouldContinue()) {
      stop();
      return null;
    }
    return {
      begin() {
        if (!active && !stopped && node) {
          source.connect(node);
          active = true;
        }
      },
      stop,
      async finish() {
        if (stopped) return;
        closeDevice();
        if (active && node && ctx?.state === "running") {
          source.disconnect();
          const ack = new Promise<void>((resolve) => {
            finishAck = resolve;
          });
          node.port.postMessage("stop");
          await ack;
        }
        cleanup();
        await writer.finish();
      },
    };
  } catch (error) {
    stop();
    throw error;
  }
}
