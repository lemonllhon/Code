import type { VoiceActiveDictationState, VoiceDictationEvent } from "../model/voiceInputTypes.js";

export const IDLE_VOICE_DICTATION_SNAPSHOT = {
  phase: "idle" as const,
  attemptId: null,
  interimText: "",
  finalText: null,
  fallbackReason: null,
  errorCode: null,
  errorMessage: null,
  canAdoptPreview: false,
  conflict: null,
};

export interface VoiceAttemptTracker {
  attemptId: string;
  generation: number;
  lastSeq: number;
  committed: boolean;
}

export function processVoiceAdapterEvent(params: {
  attempt: VoiceAttemptTracker | null;
  event: VoiceDictationEvent;
  currentInterimText: string;
  onPatch: (patch: Partial<VoiceActiveDictationState>) => void;
  onCommitFinal: (attemptId: string, finalText: string) => void;
  onTerminate: () => void;
  onReset: () => void;
}): void {
  const { attempt, event } = params;
  if (!attempt || attempt.attemptId !== event.attemptId || attempt.committed) return;

  // 旧识别器的 error/ready 也可能迟到，不能清空新通道的预览或终止本轮听写。
  if (event.generation < attempt.generation) return;
  if (event.type === "ready") {
    if (event.generation === attempt.generation && attempt.lastSeq >= 0) return;
    attempt.generation = Math.max(attempt.generation, event.generation);
    attempt.lastSeq = -1;
    params.onPatch({
      phase: "recording",
      channelId: event.channelId,
      channelName: event.channelName,
      fallbackReason: event.fallbackReason ?? null,
      isBatchOnly: Boolean(event.isBatchOnly),
    });
    return;
  }
  if (event.type === "fallback") {
    if (event.generation <= attempt.generation) return;
    attempt.generation = event.generation;
    attempt.lastSeq = -1;
    params.onPatch({
      channelId: event.channelId,
      channelName: event.channelName,
      fallbackReason: event.reason,
      isBatchOnly: Boolean(event.isBatchOnly),
      interimText: "",
    });
    return;
  }
  if (event.type === "interim") {
    if (event.generation === attempt.generation && event.seq <= attempt.lastSeq) return;
    attempt.generation = event.generation;
    attempt.lastSeq = event.seq;
    params.onPatch({ interimText: event.text });
    return;
  }
  if (event.type === "final") {
    if (event.generation === attempt.generation && event.seq <= attempt.lastSeq) return;
    attempt.generation = event.generation;
    attempt.lastSeq = event.seq;
    params.onCommitFinal(event.attemptId, event.text);
    return;
  }
  params.onTerminate();
  if (event.code === "aborted") {
    params.onReset();
    return;
  }
  params.onPatch({
    phase: "error",
    audioLevel: 0,
    errorCode: event.code,
    errorMessage: event.message ?? null,
    canAdoptPreview: Boolean(params.currentInterimText),
  });
}
