import { useCallback, useEffect, useMemo, useRef, type MutableRefObject } from "react";
import type { LexicalChatInputHandle } from "@/features/composer/LexicalChatInput.js";
import type { ComposerVoiceSelectionSnapshot } from "@/features/composer/voiceInsertion.js";
import { useOptionalTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import { useOptionalVoiceInputAdapter } from "../model/VoiceInputAdapterContext.js";
import {
  VOICE_MAX_RECORDING_SECONDS,
  createVoiceId,
  resolveVoicePrioritySummary,
} from "../model/voiceInputDefaults.js";
import { navigateToVoiceInputSettings } from "../model/voiceInputNavigation.js";
import { useVoiceInputStore } from "../model/voiceInputStore.js";
import type { VoiceDictationEvent } from "../model/voiceInputTypes.js";
import { startVoiceAudioLevelMonitor, type VoiceAudioLevelHandle } from "./voiceAudioLevel.js";
import { processVoiceAdapterEvent } from "./voiceDictationEventHandler.js";

const IDLE_SNAPSHOT = {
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

export function useVoiceDictation({
  inputApiRef,
  workspaceKey,
  sessionId,
  draftRootScopeId,
  draftResetVersion,
  remoteSessionId,
}: {
  inputApiRef: MutableRefObject<LexicalChatInputHandle | null>;
  workspaceKey: string;
  sessionId?: string | null;
  draftRootScopeId?: string;
  draftResetVersion: number;
  remoteSessionId?: string;
}) {
  const adapter = useOptionalVoiceInputAdapter();
  const openSettingsTab = useOptionalTabStore((state) => state.openSettingsTab);
  const channels = useVoiceInputStore((state) => state.channels);
  const localModels = useVoiceInputStore((state) => state.localModels);
  const dictation = useVoiceInputStore((state) => state.dictation);
  const patchDictation = useVoiceInputStore((state) => state.patchDictation);
  const resetDictation = useVoiceInputStore((state) => state.resetDictation);

  const targetKey = useMemo(
    () =>
      [workspaceKey, remoteSessionId ?? "", sessionId ?? draftRootScopeId ?? "__draft__"].join("|"),
    [draftRootScopeId, remoteSessionId, sessionId, workspaceKey],
  );
  const summary = useMemo(
    () => resolveVoicePrioritySummary(channels, localModels),
    [channels, localModels],
  );
  const isOwned = dictation.targetKey === targetKey;
  const visibleState = isOwned ? dictation : { ...dictation, ...IDLE_SNAPSHOT };

  const activeAttemptRef = useRef<{
    attemptId: string;
    targetKey: string;
    draftResetVersion: number;
    snapshot: ComposerVoiceSelectionSnapshot | null;
    generation: number;
    lastSeq: number;
    committed: boolean;
  } | null>(null);
  const timerRef = useRef<number | null>(null);
  const audioLevelRef = useRef<VoiceAudioLevelHandle | null>(null);
  const pendingFinalTextRef = useRef<string | null>(null);

  const releaseCaptureResources = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    audioLevelRef.current?.stop();
    audioLevelRef.current = null;
  }, []);

  const openSettings = useCallback(() => {
    navigateToVoiceInputSettings(openSettingsTab);
  }, [openSettingsTab]);

  const cancel = useCallback(() => {
    const attempt = activeAttemptRef.current;
    activeAttemptRef.current = null;
    pendingFinalTextRef.current = null;
    releaseCaptureResources();
    if (attempt && adapter) void adapter.cancelDictation(attempt.attemptId).catch(() => undefined);
    resetDictation();
  }, [adapter, releaseCaptureResources, resetDictation]);

  const stop = useCallback(() => {
    const attempt = activeAttemptRef.current;
    if (!attempt || !adapter) {
      cancel();
      return;
    }
    releaseCaptureResources();
    patchDictation({ phase: "finalizing", audioLevel: 0 });
    void adapter.finishDictation(attempt.attemptId).catch(() => {
      if (activeAttemptRef.current?.attemptId !== attempt.attemptId) return;
      patchDictation({
        phase: "error",
        errorCode: "timeout",
        canAdoptPreview: Boolean(useVoiceInputStore.getState().dictation.interimText),
      });
    });
  }, [adapter, cancel, patchDictation, releaseCaptureResources]);

  const commitFinalText = useCallback(
    (attemptId: string, finalText: string) => {
      const attempt = activeAttemptRef.current;
      if (!attempt || attempt.attemptId !== attemptId || attempt.committed) return;
      if (attempt.targetKey !== targetKey || attempt.draftResetVersion !== draftResetVersion) {
        cancel();
        return;
      }
      const editorApi = inputApiRef.current;
      if (!editorApi || !finalText) {
        activeAttemptRef.current = null;
        resetDictation();
        return;
      }
      if (editorApi.isComposing()) {
        pendingFinalTextRef.current = finalText;
        return;
      }
      attempt.committed = true;
      releaseCaptureResources();
      if (attempt.snapshot && editorApi.hasChangedSinceVoiceSnapshot(attempt.snapshot)) {
        patchDictation({
          phase: "conflict",
          finalText,
          audioLevel: 0,
          conflict: { attemptId, targetKey, text: finalText },
        });
        return;
      }
      editorApi.insertVoiceText(
        finalText,
        attempt.snapshot ? { mode: "snapshot", snapshot: attempt.snapshot } : { mode: "cursor" },
      );
      activeAttemptRef.current = null;
      pendingFinalTextRef.current = null;
      resetDictation();
    },
    [
      cancel,
      draftResetVersion,
      inputApiRef,
      patchDictation,
      releaseCaptureResources,
      resetDictation,
      targetKey,
    ],
  );

  const handleAdapterEvent = useCallback(
    (event: VoiceDictationEvent) => {
      processVoiceAdapterEvent({
        attempt: activeAttemptRef.current,
        event,
        currentInterimText: useVoiceInputStore.getState().dictation.interimText,
        onPatch: patchDictation,
        onCommitFinal: commitFinalText,
        onTerminate: () => {
          releaseCaptureResources();
          activeAttemptRef.current = null;
          pendingFinalTextRef.current = null;
        },
        onReset: resetDictation,
      });
    },
    [commitFinalText, patchDictation, releaseCaptureResources, resetDictation],
  );

  const start = useCallback(async () => {
    if (!summary.effectivePrimary) {
      openSettings();
      return;
    }
    if (!adapter) {
      patchDictation({
        ...IDLE_SNAPSHOT,
        targetKey,
        phase: "error",
        channelId: summary.effectivePrimary.id,
        channelName: summary.effectivePrimary.name,
        isBatchOnly: false,
        elapsedSeconds: 0,
        audioLevel: 0,
        errorCode: "backend_unavailable",
      });
      return;
    }
    const attemptId = createVoiceId("dict");
    activeAttemptRef.current = {
      attemptId,
      targetKey,
      draftResetVersion,
      snapshot: inputApiRef.current?.captureVoiceSnapshot() ?? null,
      generation: 0,
      lastSeq: -1,
      committed: false,
    };
    patchDictation({
      ...IDLE_SNAPSHOT,
      attemptId,
      targetKey,
      phase: "connecting",
      channelId: summary.effectivePrimary.id,
      channelName: summary.effectivePrimary.name,
      isBatchOnly: summary.effectivePrimary.kind === "aiProvider",
      elapsedSeconds: 0,
      audioLevel: 0,
    });

    if (
      adapter.pushAudio &&
      typeof navigator !== "undefined" &&
      typeof navigator.mediaDevices?.getUserMedia === "function"
    ) {
      try {
        audioLevelRef.current = await startVoiceAudioLevelMonitor({
          shouldContinue: () => activeAttemptRef.current?.attemptId === attemptId,
          onLevel: (audioLevel) => patchDictation({ audioLevel }),
        });
      } catch (error) {
        releaseCaptureResources();
        activeAttemptRef.current = null;
        const name = error instanceof Error ? error.name : "";
        patchDictation({
          phase: "error",
          errorCode: name === "NotAllowedError" ? "permission_denied" : "device_unavailable",
          canAdoptPreview: false,
        });
        return;
      }
    }

    const startedAt = Date.now();
    timerRef.current = window.setInterval(() => {
      if (activeAttemptRef.current?.attemptId !== attemptId) return;
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      patchDictation({ elapsedSeconds: elapsed });
      if (elapsed >= VOICE_MAX_RECORDING_SECONDS) stop();
    }, 500);

    try {
      await adapter.startDictation({
        attemptId,
        targetKey,
        channels: summary.effectiveCandidates,
        onEvent: handleAdapterEvent,
      });
    } catch (error) {
      if (activeAttemptRef.current?.attemptId !== attemptId) return;
      releaseCaptureResources();
      activeAttemptRef.current = null;
      patchDictation({
        phase: "error",
        errorCode: "network_error",
        errorMessage: error instanceof Error ? error.message : null,
        canAdoptPreview: false,
      });
    }
  }, [
    adapter,
    draftResetVersion,
    handleAdapterEvent,
    inputApiRef,
    openSettings,
    patchDictation,
    releaseCaptureResources,
    stop,
    summary.effectiveCandidates,
    summary.effectivePrimary,
    targetKey,
  ]);

  const handleMicClick = useCallback(() => {
    if (visibleState.phase === "recording" || visibleState.phase === "connecting") stop();
    else if (visibleState.phase !== "finalizing") void start();
  }, [start, stop, visibleState.phase]);

  const insertConflictAtCursor = useCallback(() => {
    if (!visibleState.conflict) return;
    inputApiRef.current?.insertVoiceText(visibleState.conflict.text, { mode: "cursor" });
    activeAttemptRef.current = null;
    pendingFinalTextRef.current = null;
    resetDictation();
  }, [inputApiRef, resetDictation, visibleState.conflict]);

  const discardConflict = useCallback(() => {
    activeAttemptRef.current = null;
    pendingFinalTextRef.current = null;
    resetDictation();
  }, [resetDictation]);

  const adoptPreview = useCallback(() => {
    if (!visibleState.interimText) return;
    inputApiRef.current?.insertVoiceText(visibleState.interimText, { mode: "cursor" });
    resetDictation();
  }, [inputApiRef, resetDictation, visibleState.interimText]);

  useEffect(() => {
    return () => {
      if (!activeAttemptRef.current) return;
      const id = activeAttemptRef.current.attemptId;
      activeAttemptRef.current = null;
      pendingFinalTextRef.current = null;
      releaseCaptureResources();
      void adapter?.cancelDictation(id).catch(() => undefined);
      resetDictation();
    };
  }, [adapter, draftResetVersion, releaseCaptureResources, resetDictation, targetKey]);

  useEffect(() => {
    const onCompositionEnd = () => {
      const pending = pendingFinalTextRef.current;
      const attempt = activeAttemptRef.current;
      if (pending && attempt) {
        pendingFinalTextRef.current = null;
        window.requestAnimationFrame(() => commitFinalText(attempt.attemptId, pending));
      }
    };
    window.addEventListener("compositionend", onCompositionEnd);
    return () => window.removeEventListener("compositionend", onCompositionEnd);
  }, [commitFinalText]);

  const blocksSubmit =
    isOwned &&
    (visibleState.phase === "connecting" ||
      visibleState.phase === "recording" ||
      visibleState.phase === "finalizing" ||
      visibleState.phase === "conflict");

  useEffect(() => {
    if (!blocksSubmit) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [blocksSubmit, cancel]);

  return {
    state: visibleState,
    hasAvailableService: summary.effectivePrimary !== null,
    blocksSubmit,
    isActive:
      isOwned &&
      (visibleState.phase === "connecting" ||
        visibleState.phase === "recording" ||
        visibleState.phase === "finalizing"),
    handleMicClick,
    cancel,
    stop,
    insertConflictAtCursor,
    discardConflict,
    adoptPreview,
    openSettings,
    dismissError: resetDictation,
  };
}
