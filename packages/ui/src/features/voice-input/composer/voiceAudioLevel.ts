export function stopVoiceMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

export interface VoiceAudioLevelHandle {
  stop: () => void;
}

/** 仅在宿主支持真实音频推送时打开麦克风做波形采样，停止或取消时立即释放设备与 AudioContext。 */
export async function startVoiceAudioLevelMonitor(options: {
  shouldContinue: () => boolean;
  onLevel: (level: number) => void;
}): Promise<VoiceAudioLevelHandle> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  if (!options.shouldContinue()) {
    stopVoiceMediaStream(stream);
    return { stop: () => {} };
  }
  let audioCtx: AudioContext | null = null;
  let rafId: number | null = null;

  if (typeof AudioContext !== "undefined") {
    const ctx = new AudioContext();
    audioCtx = ctx;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    const tickLevel = () => {
      if (!options.shouldContinue()) return;
      analyser.getByteFrequencyData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i += 1) sum += data[i] ?? 0;
      const avg = data.length > 0 ? sum / data.length / 255 : 0;
      options.onLevel(Math.min(1, avg * 2.1));
      rafId = window.requestAnimationFrame(tickLevel);
    };
    rafId = window.requestAnimationFrame(tickLevel);
  }

  return {
    stop: () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (audioCtx) {
        void audioCtx.close().catch(() => undefined);
        audioCtx = null;
      }
      stopVoiceMediaStream(stream);
    },
  };
}
