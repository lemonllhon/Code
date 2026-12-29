import { useRef, useCallback, type MutableRefObject } from "react";
import { useOptionalPlatform } from "@/shared/hooks/usePlatform.js";
import type { VoiceAudioLevelHandle } from "./voiceAudioLevel.js";
import type { VoiceInputAdapter } from "../model/voiceInputTypes.js";
import { useVoiceInputStore } from "../model/voiceInputStore.js";
import { VOICE_MAX_RECORDING_SECONDS } from "../model/voiceInputDefaults.js";

export function useVoiceCapture(
  activeAttemptRef: MutableRefObject<{ attemptId: string; finishing: boolean } | null>,
) {
  const platform = useOptionalPlatform();
  const captureController = useRef<AbortController | null>(null);
  const patchDictation = useVoiceInputStore((state) => state.patchDictation);
  const timerRef = useRef<number | null>(null);
  const audioLevelRef = useRef<VoiceAudioLevelHandle | null>(null);
  const onLimit = useRef<(() => void) | null>(null);
  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = null;
  }, []);
  const releaseCaptureResources = useCallback(() => {
    clearTimer();
    captureController.current?.abort();
    captureController.current = null;
    audioLevelRef.current?.stop();
    audioLevelRef.current = null;
  }, [clearTimer]);
  const finishCapture = useCallback(async () => {
    clearTimer();
    await audioLevelRef.current?.finish();
  }, [clearTimer]);
  const beginCapture = useCallback(() => {
    if (timerRef.current !== null) return;
    audioLevelRef.current?.begin();
    const startedAt = Date.now();
    timerRef.current = window.setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      patchDictation({ elapsedSeconds: elapsed });
      if (elapsed >= VOICE_MAX_RECORDING_SECONDS) onLimit.current?.();
    }, 500);
  }, [patchDictation]);
  const prepareCapture = useCallback(
    async (attemptId: string, adapter: VoiceInputAdapter, stop: () => void) => {
      onLimit.current = stop;
      if (adapter.pushAudio) {
        const isCurrent = () => activeAttemptRef.current?.attemptId === attemptId;
        const onError = (code: "device_unavailable" | "network_error" | "permission_denied") => {
          if (!isCurrent()) return;
          releaseCaptureResources();
          activeAttemptRef.current = null;
          void adapter.cancelDictation(attemptId).catch(() => undefined);
          patchDictation({
            phase: "error",
            errorCode: code,
            canAdoptPreview: Boolean(useVoiceInputStore.getState().dictation.interimText),
          });
        };
        try {
          if (!platform?.prepareVoiceCapture) {
            onError("device_unavailable");
            return false;
          }
          captureController.current = new AbortController();
          const capture = await platform.prepareVoiceCapture({
            signal: captureController.current.signal,
            onLimit: stop,
            shouldContinue: isCurrent,
            onError,
            onPacket: (seq, bytes) => adapter.pushAudio!(attemptId, seq, bytes),
            onLevel: (audioLevel) => {
              if (isCurrent() && !activeAttemptRef.current?.finishing)
                patchDictation({ audioLevel });
            },
          });
          // 权限请求可能在切换会话或 Esc 后才返回。过期结果不能启动 Host 或覆盖新录音。
          if (!capture || !isCurrent()) {
            capture?.stop();
            return false;
          }
          audioLevelRef.current = capture;
        } catch (error) {
          onError(
            error instanceof Error && error.name === "NotAllowedError"
              ? "permission_denied"
              : "device_unavailable",
          );
          return false;
        }
      }

      return true;
    },
    [activeAttemptRef, patchDictation, releaseCaptureResources, platform],
  );
  return { releaseCaptureResources, prepareCapture, beginCapture, finishCapture };
}
